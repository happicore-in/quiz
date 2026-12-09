import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const EXPECTED_FIREBASE_PROJECT_ID = 'quiz-754ff';
export const EXPECTED_FIREBASE_STORAGE_BUCKET = 'quiz-754ff.firebasestorage.app';

const SECURE_TOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

const PLACEHOLDER_KEYS = new Set([
  '',
  'YOUR_FIREBASE_API_KEY',
  'MY_FIREBASE_API_KEY',
  'REPLACE_WITH_FIREBASE_API_KEY',
]);

interface CachedCerts {
  certs: Record<string, string>;
  expiresAt: number;
}

let cachedCerts: CachedCerts | null = null;

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedCerts && cachedCerts.expiresAt > now) {
    return cachedCerts.certs;
  }

  const res = await fetch(SECURE_TOKEN_CERTS_URL, { method: 'GET' });
  if (!res.ok) {
    throw new Error(`Unable to fetch Firebase public signing certificates (HTTP ${res.status}).`);
  }

  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlMs = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) * 1000 : 3600 * 1000;
  const certs = (await res.json()) as Record<string, string>;

  cachedCerts = { certs, expiresAt: now + ttlMs };
  return certs;
}

export interface VerifiedFirebaseIdToken {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  issuer: string;
  audience: string;
  expiresAt: number;
}

/**
 * Cryptographically verifies a Firebase Auth ID token for project `quiz-754ff`
 * using Google's public X.509 certificates. Requires ZERO Firebase Admin SDK IAM roles
 * and works safely on any hosting tier without exposing service-account keys.
 */
export async function verifyFirebaseIdToken(
  idToken: string,
  expectedProjectId = EXPECTED_FIREBASE_PROJECT_ID
): Promise<VerifiedFirebaseIdToken> {
  const parts = idToken.trim().split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  let header: { alg?: string; kid?: string };
  let payload: {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
    email?: string;
    email_verified?: boolean;
  };

  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Unable to decode Firebase ID token payload.');
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported Firebase ID token algorithm or missing key ID.');
  }

  const certs = await fetchGooglePublicCerts();
  const certPem = certs[header.kid];
  if (!certPem) {
    throw new Error('Firebase ID token signing key ID is unknown or rotated.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();

  const sigBuf = Buffer.from(signatureB64, 'base64url');
  if (!verifier.verify(certPem, sigBuf)) {
    throw new Error('Firebase ID token signature verification failed.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${expectedProjectId}`;

  if (payload.aud !== expectedProjectId) {
    throw new Error('Firebase ID token audience does not match target project.');
  }
  if (payload.iss !== expectedIssuer) {
    throw new Error('Firebase ID token issuer does not match target project.');
  }
  if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length > 128) {
    throw new Error('Firebase ID token has an invalid subject.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase ID token has expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Firebase ID token issued-at timestamp is invalid.');
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : null,
    emailVerified: payload.email_verified === true,
    issuer: payload.iss,
    audience: payload.aud,
    expiresAt: payload.exp,
  };
}

export const EXPECTED_FIREBASE_PROJECT_NUMBER = '384905498523';

export interface FirebaseServerHealthReport {
  projectId: string;
  projectNumber: string;
  primaryDatabase: 'sqlite';
  webApiKeyConfiguredInEnv: boolean;
  webApiKeyMatchesProject: boolean;
  authAuthorizedDomains: string[];
  adminSdkMode: 'id_token_verification_only' | 'service_account_configured';
  adminSdkIamAvailable: boolean;
  firestore: {
    reachable: boolean;
    databaseExists: boolean;
    rulesBlockingUnauthenticated: boolean;
    httpStatus: number | null;
  };
  storage: {
    optional: true;
    bucket: string;
    enabled: boolean;
    httpStatus: number | null;
  };
  authCertsReachable: boolean;
  securityRuleFilesPresent: {
    firestoreRules: boolean;
    storageRules: boolean;
    blueprint: boolean;
  };
  googleOAuth: {
    projectId: string;
    projectNumber: string;
    googleProviderEnabled: boolean;
    oauthClientId: string | null;
    oauthClientOwnedByTargetProject: boolean;
    redirectUri: string | null;
    legacyAppletConfigUsed: false;
  };
}

/**
 * Server-side non-destructive health check for Firebase & Google OAuth on `quiz-754ff`.
 * Never returns API keys, tokens, or instance metadata secrets.
 */
export async function runFirebaseServerHealthCheck(): Promise<FirebaseServerHealthReport> {
  const rawWebKey = (
    process.env.VITE_FIREBASE_API_KEY ||
    process.env.FIREBASE_WEB_API_KEY ||
    process.env.FIREBASE_API_KEY ||
    ''
  ).trim();
  const webApiKeyConfiguredInEnv = Boolean(rawWebKey && !PLACEHOLDER_KEYS.has(rawWebKey));

  // Verify the configured Web API key belongs to quiz-754ff (project number 384905498523) without exposing the key
  let webApiKeyMatchesProject = false;
  let authAuthorizedDomains: string[] = [];
  let googleProviderEnabled = false;
  let oauthClientId: string | null = null;
  let oauthClientOwnedByTargetProject = false;
  let redirectUri: string | null = null;

  if (webApiKeyConfiguredInEnv) {
    try {
      const cfgRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/projects?key=${encodeURIComponent(rawWebKey)}`,
        { method: 'GET' }
      );
      if (cfgRes.ok) {
        const cfgJson = (await cfgRes.json()) as {
          projectId?: string;
          authorizedDomains?: string[];
        };
        webApiKeyMatchesProject =
          cfgJson.projectId === EXPECTED_FIREBASE_PROJECT_NUMBER ||
          cfgJson.projectId === EXPECTED_FIREBASE_PROJECT_ID;
        if (Array.isArray(cfgJson.authorizedDomains)) {
          authAuthorizedDomains = cfgJson.authorizedDomains.map(String);
        }
      }
    } catch {
      webApiKeyMatchesProject = false;
    }

    // Verify Google Sign-In OAuth Client ID active on quiz-754ff via Firebase Auth createAuthUri
    try {
      const uriRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:createAuthUri?key=${encodeURIComponent(rawWebKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            continueUri: `https://${EXPECTED_FIREBASE_PROJECT_ID}.firebaseapp.com/__/auth/handler`,
            providerId: 'google.com',
            oauthScope:
              'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.metadata.readonly https://www.googleapis.com/auth/documents.readonly',
          }),
        }
      );
      if (uriRes.ok) {
        const uriJson = (await uriRes.json()) as { authUri?: string };
        if (uriJson.authUri) {
          const parsedAuthUri = new URL(uriJson.authUri);
          const cid = parsedAuthUri.searchParams.get('client_id');
          const rUri = parsedAuthUri.searchParams.get('redirect_uri');
          googleProviderEnabled = Boolean(cid);
          oauthClientId = cid;
          oauthClientOwnedByTargetProject = Boolean(cid && cid.startsWith(`${EXPECTED_FIREBASE_PROJECT_NUMBER}-`));
          redirectUri = rUri;
        }
      }
    } catch {
      googleProviderEnabled = false;
    }
  }

  const hasServiceAccountEnv = Boolean(
    process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim() &&
      fs.existsSync(process.env.GOOGLE_APPLICATION_CREDENTIALS.trim())
  );

  // 1. Check Firestore (default) reachability without writing any data
  let fsReachable = false;
  let fsDatabaseExists = false;
  let fsRulesBlocking = false;
  let fsHttpStatus: number | null = null;
  try {
    const r = await fetch(
      `https://firestore.googleapis.com/v1/projects/${EXPECTED_FIREBASE_PROJECT_ID}/databases/(default)/documents/_health_check/ping`,
      { method: 'GET' }
    );
    fsHttpStatus = r.status;
    fsReachable = true;
    if (r.status === 403) {
      fsDatabaseExists = true;
      fsRulesBlocking = true;
    } else if (r.status === 200) {
      fsDatabaseExists = true;
      fsRulesBlocking = false;
    } else if (r.status === 404) {
      const body = await r.text();
      fsDatabaseExists = !body.toLowerCase().includes('database (default) does not exist');
    }
  } catch {
    fsReachable = false;
  }

  // 2. Check optional Firebase Storage bucket status
  let storageEnabled = false;
  let storageHttpStatus: number | null = null;
  try {
    const r = await fetch(
      `https://firebasestorage.googleapis.com/v0/b/${EXPECTED_FIREBASE_STORAGE_BUCKET}/o`,
      { method: 'GET' }
    );
    storageHttpStatus = r.status;
    storageEnabled = r.status === 200 || r.status === 403 || r.status === 401;
  } catch {
    storageEnabled = false;
  }

  // 3. Check Firebase Auth public X.509 cert availability for zero-IAM token verification
  let authCertsReachable = false;
  try {
    const certs = await fetchGooglePublicCerts();
    authCertsReachable = Object.keys(certs).length > 0;
  } catch {
    authCertsReachable = false;
  }

  const rootDir = process.cwd();

  return {
    projectId: EXPECTED_FIREBASE_PROJECT_ID,
    projectNumber: EXPECTED_FIREBASE_PROJECT_NUMBER,
    primaryDatabase: 'sqlite',
    webApiKeyConfiguredInEnv,
    webApiKeyMatchesProject,
    authAuthorizedDomains,
    adminSdkMode: hasServiceAccountEnv ? 'service_account_configured' : 'id_token_verification_only',
    adminSdkIamAvailable: hasServiceAccountEnv,
    firestore: {
      reachable: fsReachable,
      databaseExists: fsDatabaseExists,
      rulesBlockingUnauthenticated: fsRulesBlocking,
      httpStatus: fsHttpStatus,
    },
    storage: {
      optional: true,
      bucket: EXPECTED_FIREBASE_STORAGE_BUCKET,
      enabled: storageEnabled,
      httpStatus: storageHttpStatus,
    },
    authCertsReachable,
    securityRuleFilesPresent: {
      firestoreRules: fs.existsSync(path.resolve(rootDir, 'firestore.rules')),
      storageRules: fs.existsSync(path.resolve(rootDir, 'storage.rules')),
      blueprint: fs.existsSync(path.resolve(rootDir, 'firebase-blueprint.json')),
    },
    googleOAuth: {
      projectId: EXPECTED_FIREBASE_PROJECT_ID,
      projectNumber: EXPECTED_FIREBASE_PROJECT_NUMBER,
      googleProviderEnabled,
      oauthClientId,
      oauthClientOwnedByTargetProject,
      redirectUri,
      legacyAppletConfigUsed: false,
    },
  };
}
