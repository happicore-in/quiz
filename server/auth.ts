import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { db } from './db.ts';

const EPHEMERAL_SIGNING_KEY = crypto.randomBytes(32);
export const SESSION_COOKIE_NAME = 'myquiz_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

export function hasConfiguredSessionSecret(): boolean {
  const secret = process.env.SESSION_SECRET?.trim();
  return Boolean(secret && secret.length >= 16);
}

function getSigningKey(): Buffer {
  const secret = process.env.SESSION_SECRET?.trim();
  if (secret && secret.length >= 16) {
    return crypto.createHash('sha256').update(secret).digest();
  }
  return EPHEMERAL_SIGNING_KEY;
}

function getSessionEpoch(): number {
  try {
    const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get('session_epoch') as
      | { value_json: string }
      | undefined;
    if (!row) return 1;
    const parsed = Number(JSON.parse(row.value_json));
    return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
  } catch {
    return 1;
  }
}

export function bumpSessionEpoch(): number {
  const next = getSessionEpoch() + 1;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  ).run('session_epoch', JSON.stringify(next), now);
  return next;
}

interface StoredCredential {
  salt: string;
  hash: string;
  claimedAt: string;
}

function getStoredCredential(): StoredCredential | null {
  const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get('admin_credential') as
    | { value_json: string }
    | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.value_json) as StoredCredential;
  } catch {
    return null;
  }
}

export function isAuthConfigured(): boolean {
  const envPass = process.env.ADMIN_PASSCODE?.trim();
  if (envPass && envPass.length > 0) return true;
  return getStoredCredential() !== null;
}

export function getAuthSource(): 'env' | 'claimed' | 'unconfigured' {
  const envPass = process.env.ADMIN_PASSCODE?.trim();
  if (envPass && envPass.length > 0) return 'env';
  return getStoredCredential() ? 'claimed' : 'unconfigured';
}

export function claimInitialPasscode(passcode: string): { ok: boolean; error?: string } {
  if (isAuthConfigured()) {
    return { ok: false, error: 'Passcode has already been configured.' };
  }
  if (passcode.trim().length < 4) {
    return { ok: false, error: 'Passcode must be at least 4 characters.' };
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(passcode, salt, 64).toString('hex');
  const now = new Date().toISOString();
  try {
    db.prepare('INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)').run(
      'admin_credential',
      JSON.stringify({ salt, hash, claimedAt: now }),
      now
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('unique') || msg.toLowerCase().includes('primary key')) {
      return { ok: false, error: 'Passcode has already been configured.' };
    }
    throw err;
  }
  return { ok: true };
}

export function verifyPasscode(passcode: string): boolean {
  const envPass = process.env.ADMIN_PASSCODE?.trim();
  if (envPass && envPass.length > 0) {
    const a = Buffer.from(passcode);
    const b = Buffer.from(envPass);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
  const stored = getStoredCredential();
  if (!stored) return false;
  const candidateHash = crypto.scryptSync(passcode, stored.salt, 64);
  const storedHash = Buffer.from(stored.hash, 'hex');
  if (candidateHash.length !== storedHash.length) return false;
  return crypto.timingSafeEqual(candidateHash, storedHash);
}

export function updateClaimedPasscode(currentPasscode: string, nextPasscode: string): { ok: boolean; error?: string } {
  if (process.env.ADMIN_PASSCODE?.trim()) {
    return { ok: false, error: 'Passcode is managed via ADMIN_PASSCODE environment secret.' };
  }
  if (!verifyPasscode(currentPasscode)) {
    return { ok: false, error: 'Current passcode is incorrect.' };
  }
  if (nextPasscode.trim().length < 4) {
    return { ok: false, error: 'New passcode must be at least 4 characters.' };
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(nextPasscode, salt, 64).toString('hex');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  ).run('admin_credential', JSON.stringify({ salt, hash, claimedAt: now }), now);
  bumpSessionEpoch();
  return { ok: true };
}

interface SessionPayload {
  sub: string;
  jti: string;
  ver: number;
  iat: number;
  exp: number;
}

export function issueToken(ttlSeconds = SESSION_TTL_SECONDS): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    sub: 'owner',
    jti: crypto.randomBytes(12).toString('hex'),
    ver: getSessionEpoch(),
    iat: now,
    exp: now + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningKey()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function decodePayload(token: string): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', getSigningKey()).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
  } catch {
    return null;
  }
}

export function verifyToken(token: string): boolean {
  const payload = decodePayload(token);
  if (!payload) return false;
  const now = Math.floor(Date.now() / 1000);
  if (payload.sub !== 'owner' || payload.exp <= now) return false;
  if (payload.ver !== getSessionEpoch()) return false;

  // Sweep expired revocations and check persistent SQLite revocation table
  try {
    db.prepare('DELETE FROM revoked_tokens WHERE expires_at <= ?').run(now);
    if (payload.jti) {
      const revoked = db.prepare('SELECT jti FROM revoked_tokens WHERE jti = ?').get(payload.jti) as
        | { jti: string }
        | undefined;
      if (revoked) return false;
    }
  } catch {
    return false;
  }

  return true;
}

export function revokeToken(token: string): void {
  const payload = decodePayload(token);
  if (!payload?.jti) return;
  try {
    db.prepare(
      `INSERT INTO revoked_tokens (jti, expires_at) VALUES (?, ?)
       ON CONFLICT(jti) DO UPDATE SET expires_at = excluded.expires_at`
    ).run(payload.jti, payload.exp);
  } catch {
    // ignore storage failures during cleanup
  }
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

export function extractAuthFromRequest(req: Request): { token: string; source: 'bearer' | 'cookie' | null } {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return { token: bearer, source: 'bearer' };
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) return { token: cookieToken, source: 'cookie' };
  return { token: '', source: null };
}

function buildCookieAttributes(req: Request, maxAgeSeconds: number): string {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  const isHttps = req.secure || forwardedProto === 'https';
  const isLocalHttp = !isHttps && (host.startsWith('localhost') || host.startsWith('127.0.0.1'));
  // Emit HttpOnly; Secure; SameSite=None; Partitioned in HTTPS preview/production (and localhost where browsers allow Secure)
  // Note: for plain http://127.0.0.1, SameSite=Lax without Secure works reliably across Node/headless browsers when non-HTTPS.
  if (isHttps) {
    return `HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=${maxAgeSeconds}`;
  }
  if (isLocalHttp) {
    return `HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
  }
  return `HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=${maxAgeSeconds}`;
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const attrs = buildCookieAttributes(req, SESSION_TTL_SECONDS);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; ${attrs}`);
}

export function clearSessionCookie(req: Request, res: Response): void {
  const attrs = buildCookieAttributes(req, 0);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=; ${attrs}`);
}

export function getAllowedOrigins(): Set<string> {
  const raw = process.env.ALLOWED_ORIGINS || '';
  const origins = raw
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => o.startsWith('https://') || o.startsWith('http://localhost') || o.startsWith('http://127.0.0.1'));
  return new Set(origins);
}

function hasValidCsrfCheck(req: Request): boolean {
  const requestedWith = String(req.headers['x-requested-with'] || '');
  if (requestedWith === 'MyQuizAI') return true;
  const origin = req.headers.origin;
  if (origin && getAllowedOrigins().has(origin.replace(/\/+$/, ''))) {
    return true;
  }
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      return originHost === host;
    } catch {
      return false;
    }
  }
  return false;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const { token, source } = extractAuthFromRequest(req);
  if (!token || !verifyToken(token)) {
    res.status(401).json({ error: 'Authentication required or session expired.' });
    return;
  }

  // Enforce CSRF protection on cookie-authenticated mutations
  if (source === 'cookie' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())) {
    if (!hasValidCsrfCheck(req)) {
      res.status(403).json({ error: 'CSRF check failed for cookie-authenticated request.' });
      return;
    }
  }

  next();
}

