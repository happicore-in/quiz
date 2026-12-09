import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getAdminAuth, getAdminDb } from './firebaseAdmin.js';

/**
 * MyQuiz AI — Vercel Serverless Passcode Authentication & Firestore Session Bridge
 *
 * Security invariants:
 * - Firestore `_system/auth` is the SOLE passcode source. `ADMIN_PASSCODE` env var is NEVER read
 *   or accepted as an authentication bypass.
 * - Uses the exact same `crypto.scryptSync(passcode, salt, 64)` hash format as `server/auth.ts`
 *   so existing passcodes (including `123456` or migrated scrypt hashes) work without forcing changes.
 * - Persistent 90-day `HttpOnly; SameSite=Lax` cookie survives browser refresh & restart with ZERO
 *   inactivity-based auto-lock.
 * - Immediate server-side revocation on logout (`_system/auth/revokedSessions/{jti}`) and passcode
 *   change (`_system/auth.sessionEpoch` increment), paired with Firebase Custom Token claims
 *   (`{ myquizOwner: true, sessionEpoch, jti }`) checked by `firestore.rules` AND
 *   `revokeRefreshTokens('myquiz_owner')`.
 */

export const OWNER_UID = 'myquiz_owner';
export const SESSION_COOKIE_NAME = 'myquiz_session';
export const SETUP_NONCE_COOKIE_NAME = 'myquiz_setup_nonce';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 90; // 90 days; no inactivity auto-lock
export const SETUP_NONCE_TTL_SECONDS = 60 * 15; // 15 minutes for first-time browser setup flow
export const AUTH_DOC_COLLECTION = '_system';
export const AUTH_DOC_ID = 'auth';
export const REVOKED_SESSIONS_SUBCOLLECTION = 'revokedSessions';

const MAX_FAILED_LOGIN_ATTEMPTS = 10;
const LOGIN_LOCKOUT_SECONDS = 60;
const MAX_PASSCODE_LENGTH = 128;

export interface StoredAuthRecord {
  passcodeSalt: string;
  passcodeHash: string;
  sessionEpoch: number;
  claimedAt: string;
  updatedAt: string;
  failedAttempts?: number;
  lockedUntil?: number | null;
}

export interface SessionPayload {
  sub: typeof OWNER_UID;
  jti: string;
  ver: number;
  iat: number;
  exp: number;
}

export interface AuthStore {
  getAuthRecord(): Promise<StoredAuthRecord | null>;
  claimAuthRecordAtomic(record: StoredAuthRecord): Promise<{ ok: true } | { ok: false; error: string }>;
  updateAuthRecordAtomic(
    updater: (current: StoredAuthRecord | null) =>
      | { ok: true; next: StoredAuthRecord }
      | { ok: false; error: string; statusCode?: number }
  ): Promise<{ ok: true; record: StoredAuthRecord } | { ok: false; error: string; statusCode: number }>;
  isSessionRevoked(jti: string): Promise<boolean>;
  revokeSession(jti: string, expiresAtSec: number): Promise<void>;
  createCustomToken(uid: string, claims: Record<string, unknown>): Promise<string>;
  revokeRefreshTokens(uid: string): Promise<void>;
}

export function createFirestoreAuthStore(): AuthStore {
  return {
    async getAuthRecord(): Promise<StoredAuthRecord | null> {
      const db = getAdminDb();
      const snap = await db.collection(AUTH_DOC_COLLECTION).doc(AUTH_DOC_ID).get();
      if (!snap.exists) return null;
      const d = snap.data();
      if (!d || typeof d.passcodeSalt !== 'string' || typeof d.passcodeHash !== 'string') {
        return null;
      }
      const epoch = Number(d.sessionEpoch);
      return {
        passcodeSalt: d.passcodeSalt,
        passcodeHash: d.passcodeHash,
        sessionEpoch: Number.isFinite(epoch) && epoch >= 1 ? Math.floor(epoch) : 1,
        claimedAt: String(d.claimedAt || ''),
        updatedAt: String(d.updatedAt || ''),
        failedAttempts: typeof d.failedAttempts === 'number' ? d.failedAttempts : 0,
        lockedUntil: typeof d.lockedUntil === 'number' ? d.lockedUntil : null,
      };
    },

    async claimAuthRecordAtomic(record: StoredAuthRecord): Promise<{ ok: true } | { ok: false; error: string }> {
      const db = getAdminDb();
      const docRef = db.collection(AUTH_DOC_COLLECTION).doc(AUTH_DOC_ID);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(docRef);
        if (snap.exists && snap.data()?.passcodeHash) {
          return { ok: false as const, error: 'Passcode has already been configured.' };
        }
        tx.set(docRef, record);
        return { ok: true as const };
      });
    },

    async updateAuthRecordAtomic(updater) {
      const db = getAdminDb();
      const docRef = db.collection(AUTH_DOC_COLLECTION).doc(AUTH_DOC_ID);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(docRef);
        let current: StoredAuthRecord | null = null;
        if (snap.exists) {
          const d = snap.data();
          if (d && typeof d.passcodeSalt === 'string' && typeof d.passcodeHash === 'string') {
            const epoch = Number(d.sessionEpoch);
            current = {
              passcodeSalt: d.passcodeSalt,
              passcodeHash: d.passcodeHash,
              sessionEpoch: Number.isFinite(epoch) && epoch >= 1 ? Math.floor(epoch) : 1,
              claimedAt: String(d.claimedAt || ''),
              updatedAt: String(d.updatedAt || ''),
              failedAttempts: typeof d.failedAttempts === 'number' ? d.failedAttempts : 0,
              lockedUntil: typeof d.lockedUntil === 'number' ? d.lockedUntil : null,
            };
          }
        }
        const decision = updater(current);
        if (!decision.ok) {
          return { ok: false as const, error: decision.error, statusCode: decision.statusCode ?? 400 };
        }
        tx.set(docRef, decision.next);
        return { ok: true as const, record: decision.next };
      });
    },

    async isSessionRevoked(jti: string): Promise<boolean> {
      const db = getAdminDb();
      const snap = await db
        .collection(AUTH_DOC_COLLECTION)
        .doc(AUTH_DOC_ID)
        .collection(REVOKED_SESSIONS_SUBCOLLECTION)
        .doc(jti)
        .get();
      return snap.exists;
    },

    async revokeSession(jti: string, expiresAtSec: number): Promise<void> {
      const db = getAdminDb();
      await db
        .collection(AUTH_DOC_COLLECTION)
        .doc(AUTH_DOC_ID)
        .collection(REVOKED_SESSIONS_SUBCOLLECTION)
        .doc(jti)
        .set({
          revokedAt: new Date().toISOString(),
          expiresAt: expiresAtSec,
        });
    },

    async createCustomToken(uid: string, claims: Record<string, unknown>): Promise<string> {
      return getAdminAuth().createCustomToken(uid, claims);
    },

    async revokeRefreshTokens(uid: string): Promise<void> {
      await getAdminAuth().revokeRefreshTokens(uid);
    },
  };
}

export function hasConfiguredSessionSecret(env: NodeJS.ProcessEnv = process.env): boolean {
  const secret = env.SESSION_SECRET?.trim();
  return Boolean(secret && secret.length >= 16);
}

export function getSigningKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const secret = env.SESSION_SECRET?.trim();
  if (!secret || secret.length < 16) {
    throw new Error('SESSION_SECRET environment variable must be configured with at least 16 characters.');
  }
  return crypto.createHash('sha256').update(secret).digest();
}

export function hashPasscode(passcode: string, existingSalt?: string): { salt: string; hash: string } {
  const salt = existingSalt ?? crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return { salt, hash };
}

export function verifyPasscodeHash(passcode: string, salt: string, expectedHashHex: string): boolean {
  if (!salt || !expectedHashHex) return false;
  const candidate = crypto.scryptSync(passcode, salt, 64);
  const stored = Buffer.from(expectedHashHex, 'hex');
  if (candidate.length !== stored.length) return false;
  return crypto.timingSafeEqual(candidate, stored);
}

export function signSessionToken(
  sessionEpoch: number,
  options?: { ttlSeconds?: number; jti?: string; nowSec?: number; env?: NodeJS.ProcessEnv }
): { token: string; payload: SessionPayload } {
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  const ttl = options?.ttlSeconds ?? SESSION_TTL_SECONDS;
  const payload: SessionPayload = {
    sub: OWNER_UID,
    jti: options?.jti ?? crypto.randomBytes(16).toString('hex'),
    ver: sessionEpoch,
    iat: nowSec,
    exp: nowSec + ttl,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningKey(options?.env)).update(encoded).digest('base64url');
  return { token: `${encoded}.${sig}`, payload };
}

export function decodeAndVerifyTokenSignature(
  token: string,
  env: NodeJS.ProcessEnv = process.env
): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  let expectedSig: string;
  try {
    expectedSig = crypto.createHmac('sha256', getSigningKey(env)).update(encoded).digest('base64url');
  } catch {
    return null;
  }
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<SessionPayload>;
    if (
      parsed.sub !== OWNER_UID ||
      typeof parsed.jti !== 'string' ||
      parsed.jti.length < 16 ||
      typeof parsed.ver !== 'number' ||
      typeof parsed.iat !== 'number' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    return parsed as SessionPayload;
  } catch {
    return null;
  }
}

export async function verifyActiveSession(
  token: string,
  store: AuthStore,
  options?: { nowSec?: number; env?: NodeJS.ProcessEnv }
): Promise<{ valid: true; payload: SessionPayload; authRecord: StoredAuthRecord } | { valid: false }> {
  if (!token) return { valid: false };
  const payload = decodeAndVerifyTokenSignature(token, options?.env);
  if (!payload) return { valid: false };

  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  if (payload.exp <= nowSec) return { valid: false };

  const authRecord = await store.getAuthRecord();
  if (!authRecord) return { valid: false };
  if (payload.ver !== authRecord.sessionEpoch) return { valid: false };

  const revoked = await store.isSessionRevoked(payload.jti);
  if (revoked) return { valid: false };

  return { valid: true, payload, authRecord };
}

export async function mintFirebaseOwnerToken(
  store: AuthStore,
  sessionEpoch: number,
  jti: string
): Promise<string> {
  return store.createCustomToken(OWNER_UID, {
    myquizOwner: true,
    sessionEpoch,
    jti,
  });
}

export async function claimInitialPasscodeService(
  passcode: string,
  store: AuthStore,
  options?: { env?: NodeJS.ProcessEnv; nowSec?: number }
): Promise<
  | { ok: true; token: string; payload: SessionPayload; firebaseCustomToken: string; sessionEpoch: number }
  | { ok: false; error: string; statusCode: number }
> {
  if (!hasConfiguredSessionSecret(options?.env)) {
    return {
      ok: false,
      error: 'SESSION_SECRET environment variable must be configured (min 16 chars) before claiming passcode.',
      statusCode: 503,
    };
  }
  if (typeof passcode !== 'string' || passcode.trim().length < 4) {
    return { ok: false, error: 'Passcode must be at least 4 characters.', statusCode: 400 };
  }
  if (passcode.length > MAX_PASSCODE_LENGTH) {
    return { ok: false, error: `Passcode must be at most ${MAX_PASSCODE_LENGTH} characters.`, statusCode: 400 };
  }

  // Fast pre-check avoids unnecessary scrypt CPU work if already claimed; atomic transaction below still prevents races
  const existingRecord = await store.getAuthRecord();
  if (existingRecord) {
    return { ok: false, error: 'Passcode has already been configured.', statusCode: 409 };
  }

  const { salt, hash } = hashPasscode(passcode);
  const nowIso = new Date((options?.nowSec ?? Math.floor(Date.now() / 1000)) * 1000).toISOString();
  const record: StoredAuthRecord = {
    passcodeSalt: salt,
    passcodeHash: hash,
    sessionEpoch: 1,
    claimedAt: nowIso,
    updatedAt: nowIso,
    failedAttempts: 0,
    lockedUntil: null,
  };

  const claimed = await store.claimAuthRecordAtomic(record);
  if (!claimed.ok) {
    return { ok: false, error: claimed.error, statusCode: 409 };
  }

  const { token, payload } = signSessionToken(1, { env: options?.env, nowSec: options?.nowSec });
  const firebaseCustomToken = await mintFirebaseOwnerToken(store, 1, payload.jti);
  return { ok: true, token, payload, firebaseCustomToken, sessionEpoch: 1 };
}

export async function loginWithPasscodeService(
  passcode: string,
  store: AuthStore,
  options?: { env?: NodeJS.ProcessEnv; nowSec?: number }
): Promise<
  | { ok: true; token: string; payload: SessionPayload; firebaseCustomToken: string; sessionEpoch: number }
  | { ok: false; error: string; statusCode: number }
> {
  if (!hasConfiguredSessionSecret(options?.env)) {
    return {
      ok: false,
      error: 'SESSION_SECRET environment variable must be configured (min 16 chars).',
      statusCode: 503,
    };
  }
  if (typeof passcode !== 'string' || passcode.length === 0) {
    return { ok: false, error: 'Passcode is required.', statusCode: 400 };
  }
  if (passcode.length > MAX_PASSCODE_LENGTH) {
    return { ok: false, error: 'Invalid passcode.', statusCode: 401 };
  }

  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  const nowIso = new Date(nowSec * 1000).toISOString();

  const authCheck = await store.updateAuthRecordAtomic((current) => {
    if (!current) {
      return { ok: false, error: 'Passcode has not been configured yet.', statusCode: 400 };
    }
    if (current.lockedUntil && current.lockedUntil > nowSec) {
      const waitSec = Math.max(1, Math.ceil(current.lockedUntil - nowSec));
      return {
        ok: false,
        error: `Too many failed passcode attempts. Try again in ${waitSec}s.`,
        statusCode: 429,
      };
    }

    const valid = verifyPasscodeHash(passcode, current.passcodeSalt, current.passcodeHash);
    if (!valid) {
      const nextFailed = (current.failedAttempts ?? 0) + 1;
      const shouldLock = nextFailed >= MAX_FAILED_LOGIN_ATTEMPTS;
      return {
        ok: true,
        next: {
          ...current,
          failedAttempts: shouldLock ? 0 : nextFailed,
          lockedUntil: shouldLock ? nowSec + LOGIN_LOCKOUT_SECONDS : null,
          updatedAt: nowIso,
        },
      };
    }

    return {
      ok: true,
      next: {
        ...current,
        failedAttempts: 0,
        lockedUntil: null,
        updatedAt: current.updatedAt || nowIso,
      },
    };
  });

  if (!authCheck.ok) {
    return { ok: false, error: authCheck.error, statusCode: authCheck.statusCode };
  }

  const record = authCheck.record;
  const verifiedNow = verifyPasscodeHash(passcode, record.passcodeSalt, record.passcodeHash);
  if (!verifiedNow) {
    if (record.lockedUntil && record.lockedUntil > nowSec) {
      return {
        ok: false,
        error: `Too many failed passcode attempts. Try again in ${LOGIN_LOCKOUT_SECONDS}s.`,
        statusCode: 429,
      };
    }
    return { ok: false, error: 'Invalid passcode.', statusCode: 401 };
  }

  const { token, payload } = signSessionToken(record.sessionEpoch, { env: options?.env, nowSec });
  const firebaseCustomToken = await mintFirebaseOwnerToken(store, record.sessionEpoch, payload.jti);
  return { ok: true, token, payload, firebaseCustomToken, sessionEpoch: record.sessionEpoch };
}

export async function logoutSessionService(
  token: string,
  store: AuthStore,
  options?: { env?: NodeJS.ProcessEnv }
): Promise<{ ok: true; revokedJti: string | null }> {
  const payload = token ? decodeAndVerifyTokenSignature(token, options?.env) : null;
  if (payload?.jti) {
    await store.revokeSession(payload.jti, payload.exp);
    try {
      await store.revokeRefreshTokens(OWNER_UID);
    } catch {
      // If user record hasn't signed in to Firebase Auth yet, revokeRefreshTokens can throw user-not-found;
      // revokedSessions/{jti} still blocks all Vercel API calls & Firestore rule evaluations immediately.
    }
    return { ok: true, revokedJti: payload.jti };
  }
  return { ok: true, revokedJti: null };
}

export async function changePasscodeService(
  currentPasscode: string,
  nextPasscode: string,
  store: AuthStore,
  options?: { env?: NodeJS.ProcessEnv; nowSec?: number }
): Promise<
  | { ok: true; token: string; payload: SessionPayload; firebaseCustomToken: string; sessionEpoch: number }
  | { ok: false; error: string; statusCode: number }
> {
  if (!hasConfiguredSessionSecret(options?.env)) {
    return {
      ok: false,
      error: 'SESSION_SECRET environment variable must be configured (min 16 chars).',
      statusCode: 503,
    };
  }
  if (typeof currentPasscode !== 'string' || typeof nextPasscode !== 'string') {
    return { ok: false, error: 'Current and new passcodes are required.', statusCode: 400 };
  }
  if (nextPasscode.trim().length < 4) {
    return { ok: false, error: 'New passcode must be at least 4 characters.', statusCode: 400 };
  }
  if (currentPasscode.length > MAX_PASSCODE_LENGTH || nextPasscode.length > MAX_PASSCODE_LENGTH) {
    return { ok: false, error: `Passcode must be at most ${MAX_PASSCODE_LENGTH} characters.`, statusCode: 400 };
  }

  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  const nowIso = new Date(nowSec * 1000).toISOString();
  const { salt, hash } = hashPasscode(nextPasscode);

  const updated = await store.updateAuthRecordAtomic((current) => {
    if (!current) {
      return { ok: false, error: 'Passcode has not been configured yet.', statusCode: 400 };
    }
    if (!verifyPasscodeHash(currentPasscode, current.passcodeSalt, current.passcodeHash)) {
      return { ok: false, error: 'Current passcode is incorrect.', statusCode: 400 };
    }
    return {
      ok: true,
      next: {
        ...current,
        passcodeSalt: salt,
        passcodeHash: hash,
        sessionEpoch: current.sessionEpoch + 1,
        failedAttempts: 0,
        lockedUntil: null,
        updatedAt: nowIso,
      },
    };
  });

  if (!updated.ok) {
    return { ok: false, error: updated.error, statusCode: updated.statusCode };
  }

  try {
    await store.revokeRefreshTokens(OWNER_UID);
  } catch {
    // Non-fatal if user hasn't signed into Firebase Auth yet; sessionEpoch increment already invalidates old sessions.
  }

  const nextEpoch = updated.record.sessionEpoch;
  const { token, payload } = signSessionToken(nextEpoch, { env: options?.env, nowSec });
  const firebaseCustomToken = await mintFirebaseOwnerToken(store, nextEpoch, payload.jti);
  return { ok: true, token, payload, firebaseCustomToken, sessionEpoch: nextEpoch };
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

export function extractAuthFromRequest(req: Pick<VercelRequest, 'headers'>): {
  token: string;
  source: 'bearer' | 'cookie' | null;
} {
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return { token: bearer, source: 'bearer' };
  }
  const cookieHeader = typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined;
  const cookies = parseCookies(cookieHeader);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) return { token: cookieToken, source: 'cookie' };
  return { token: '', source: null };
}

export function buildSessionCookieHeader(
  req: Pick<VercelRequest, 'headers'>,
  token: string,
  maxAgeSeconds: number
): string {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  const isLocalHttp =
    forwardedProto !== 'https' &&
    (host.startsWith('localhost') || host.startsWith('127.0.0.1'));

  const encodedVal = token ? encodeURIComponent(token) : '';
  const attrs = isLocalHttp
    ? `HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`
    : `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
  return `${SESSION_COOKIE_NAME}=${encodedVal}; ${attrs}`;
}

export function setSessionCookie(req: VercelRequest, res: VercelResponse, token: string): void {
  res.setHeader('Set-Cookie', buildSessionCookieHeader(req, token, SESSION_TTL_SECONDS));
}

export function clearSessionCookie(req: VercelRequest, res: VercelResponse): void {
  res.setHeader('Set-Cookie', buildSessionCookieHeader(req, '', 0));
}

function isLocalHttpRequest(req: Pick<VercelRequest, 'headers'>): boolean {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  return (
    forwardedProto !== 'https' &&
    (host.startsWith('localhost') || host.startsWith('127.0.0.1'))
  );
}

export function signSetupNonce(options?: { nowSec?: number; env?: NodeJS.ProcessEnv }): string {
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  const payload = {
    purpose: 'initial_setup',
    nonce: crypto.randomBytes(16).toString('hex'),
    iat: nowSec,
    exp: nowSec + SETUP_NONCE_TTL_SECONDS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningKey(options?.env)).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySetupNonceValue(
  token: string,
  options?: { nowSec?: number; env?: NodeJS.ProcessEnv }
): { ok: true } | { ok: false; expired: boolean } {
  if (!token) return { ok: false, expired: false };
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, expired: false };
  const [encoded, sig] = parts;
  if (!encoded || !sig) return { ok: false, expired: false };
  let expectedSig: string;
  try {
    expectedSig = crypto.createHmac('sha256', getSigningKey(options?.env)).update(encoded).digest('base64url');
  } catch {
    return { ok: false, expired: false };
  }
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, expired: false };
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      purpose?: string;
      nonce?: string;
      iat?: number;
      exp?: number;
    };
    if (
      parsed.purpose !== 'initial_setup' ||
      typeof parsed.nonce !== 'string' ||
      parsed.nonce.length < 16 ||
      typeof parsed.iat !== 'number' ||
      typeof parsed.exp !== 'number'
    ) {
      return { ok: false, expired: false };
    }
    const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
    if (parsed.exp <= nowSec) {
      return { ok: false, expired: true };
    }
    return { ok: true };
  } catch {
    return { ok: false, expired: false };
  }
}

export function buildSetupNonceCookieHeader(
  req: Pick<VercelRequest, 'headers'>,
  nonceToken: string,
  maxAgeSeconds: number
): string {
  const encodedVal = nonceToken ? encodeURIComponent(nonceToken) : '';
  const attrs = isLocalHttpRequest(req)
    ? `HttpOnly; SameSite=Strict; Path=/api/auth/setup; Max-Age=${maxAgeSeconds}`
    : `HttpOnly; Secure; SameSite=Strict; Path=/api/auth/setup; Max-Age=${maxAgeSeconds}`;
  return `${SETUP_NONCE_COOKIE_NAME}=${encodedVal}; ${attrs}`;
}

export function setSetupNonceCookie(
  req: VercelRequest,
  res: VercelResponse,
  options?: { nowSec?: number; env?: NodeJS.ProcessEnv }
): void {
  const nonceToken = signSetupNonce(options);
  res.setHeader('Set-Cookie', buildSetupNonceCookieHeader(req, nonceToken, SETUP_NONCE_TTL_SECONDS));
}

export function setSessionAndClearSetupCookies(
  req: VercelRequest,
  res: VercelResponse,
  sessionToken: string
): void {
  res.setHeader('Set-Cookie', [
    buildSessionCookieHeader(req, sessionToken, SESSION_TTL_SECONDS),
    buildSetupNonceCookieHeader(req, '', 0),
  ]);
}

export function canIssueSetupNonce(req: Pick<VercelRequest, 'headers'>): boolean {
  if (String(req.headers['x-requested-with'] || '') !== 'MyQuizAI') {
    return false;
  }
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin') {
    return false;
  }
  return true;
}

export function verifySetupRequestGuard(
  req: Pick<VercelRequest, 'headers'>,
  options?: { nowSec?: number; env?: NodeJS.ProcessEnv }
): { ok: true } | { ok: false; error: string } {
  const env = options?.env ?? process.env;
  if (String(env.DISABLE_INITIAL_SETUP || '').trim().toLowerCase() === 'true') {
    return { ok: false, error: 'Initial passcode setup is disabled by server configuration.' };
  }

  if (String(req.headers['x-requested-with'] || '') !== 'MyQuizAI') {
    return { ok: false, error: 'Initial passcode setup must be submitted from the application UI.' };
  }

  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return { ok: false, error: 'Invalid content type for initial passcode setup.' };
  }

  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin') {
    return { ok: false, error: 'Cross-site initial passcode setup requests are not allowed.' };
  }

  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
  if (!origin || !host) {
    return { ok: false, error: 'Initial passcode setup requires a verified same-origin browser request.' };
  }
  try {
    if (new URL(origin).host.toLowerCase() !== host.toLowerCase()) {
      return { ok: false, error: 'Origin mismatch for initial passcode setup.' };
    }
  } catch {
    return { ok: false, error: 'Invalid request origin.' };
  }

  const cookieHeader = typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined;
  const cookies = parseCookies(cookieHeader);
  const nonceCheck = verifySetupNonceValue(cookies[SETUP_NONCE_COOKIE_NAME] || '', options);
  if (!nonceCheck.ok) {
    return {
      ok: false,
      error: nonceCheck.expired
        ? 'Setup session expired. Refresh the page and submit your passcode again.'
        : 'Missing setup session token. Refresh the page and submit your passcode from the setup screen.',
    };
  }

  return { ok: true };
}

export function setNoStoreHeaders(res: VercelResponse): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
}

export function hasValidCsrfCheck(req: Pick<VercelRequest, 'headers'>): boolean {
  const requestedWith = String(req.headers['x-requested-with'] || '');
  if (requestedWith === 'MyQuizAI') return true;
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  if (origin && host) {
    try {
      return new URL(origin).host.toLowerCase() === host.toLowerCase();
    } catch {
      return false;
    }
  }
  return false;
}

export async function requireAuthenticatedRequest(
  req: VercelRequest,
  res: VercelResponse,
  store: AuthStore = createFirestoreAuthStore()
): Promise<{ payload: SessionPayload; authRecord: StoredAuthRecord } | null> {
  const { token, source } = extractAuthFromRequest(req);
  const verification = await verifyActiveSession(token, store);
  if (!verification.valid) {
    res.status(401).json({ error: 'Authentication required or session expired.' });
    return null;
  }

  const method = (req.method || 'GET').toUpperCase();
  if (source === 'cookie' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    if (!hasValidCsrfCheck(req)) {
      res.status(403).json({ error: 'CSRF check failed for cookie-authenticated request.' });
      return null;
    }
  }

  return { payload: verification.payload, authRecord: verification.authRecord };
}

export function readJsonBody<T extends Record<string, unknown>>(req: VercelRequest): T {
  if (req.body && typeof req.body === 'object') {
    return req.body as T;
  }
  if (typeof req.body === 'string' && req.body.trim()) {
    try {
      return JSON.parse(req.body) as T;
    } catch {
      return {} as T;
    }
  }
  return {} as T;
}
