import { cert, getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

export const EXPECTED_FIREBASE_PROJECT_ID = 'quiz-754ff';
const ADMIN_APP_NAME = 'myquiz-vercel-admin';

interface AdminCredentialConfig {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

function normalizePrivateKey(raw: string): string {
  const trimmed = raw.trim().replace(/^["']|["']$/g, '');
  return trimmed.replace(/\\n/g, '\n');
}

function readAdminCredentialConfig(): AdminCredentialConfig | null {
  const projectId = (process.env.FIREBASE_PROJECT_ID || EXPECTED_FIREBASE_PROJECT_ID).trim();
  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim();
  const privateKeyRaw = process.env.FIREBASE_PRIVATE_KEY || '';

  if (clientEmail && privateKeyRaw.trim()) {
    return {
      projectId,
      clientEmail,
      privateKey: normalizePrivateKey(privateKeyRaw),
    };
  }

  const serviceAccountJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (serviceAccountJson) {
    try {
      const parsed = JSON.parse(serviceAccountJson) as {
        project_id?: string;
        client_email?: string;
        private_key?: string;
      };
      if (parsed.client_email && parsed.private_key) {
        return {
          projectId: (parsed.project_id || projectId).trim(),
          clientEmail: parsed.client_email.trim(),
          privateKey: normalizePrivateKey(parsed.private_key),
        };
      }
    } catch {
      return null;
    }
  }

  return null;
}

export function isFirebaseAdminConfigured(): boolean {
  const cfg = readAdminCredentialConfig();
  return Boolean(cfg && cfg.projectId === EXPECTED_FIREBASE_PROJECT_ID && cfg.clientEmail && cfg.privateKey);
}

export function getFirebaseAdminStatus(): {
  configured: boolean;
  projectId: string;
  projectMatchesExpected: boolean;
} {
  const cfg = readAdminCredentialConfig();
  const projectId = cfg?.projectId || (process.env.FIREBASE_PROJECT_ID || EXPECTED_FIREBASE_PROJECT_ID).trim();
  return {
    configured: Boolean(cfg && cfg.clientEmail && cfg.privateKey),
    projectId,
    projectMatchesExpected: projectId === EXPECTED_FIREBASE_PROJECT_ID,
  };
}

export function getAdminApp(): App {
  const existing = getApps().find((a) => a.name === ADMIN_APP_NAME);
  if (existing) return existing;

  const cfg = readAdminCredentialConfig();
  if (!cfg) {
    throw new Error(
      'Firebase Admin SDK credentials are not configured. Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY in Vercel environment variables.'
    );
  }
  if (cfg.projectId !== EXPECTED_FIREBASE_PROJECT_ID) {
    throw new Error(
      `Firebase Admin project mismatch: expected "${EXPECTED_FIREBASE_PROJECT_ID}" but received "${cfg.projectId}".`
    );
  }

  return initializeApp(
    {
      credential: cert({
        projectId: cfg.projectId,
        clientEmail: cfg.clientEmail,
        privateKey: cfg.privateKey,
      }),
      projectId: cfg.projectId,
    },
    ADMIN_APP_NAME
  );
}

export function getAdminAuth(): Auth {
  const app = getAdminApp();
  return getAuth(app);
}

export function getAdminDb(): Firestore {
  const app = getAdminApp();
  return getFirestore(app);
}

export function resetAdminAppForTests(): void {
  // Helper only for isolated unit tests when verifying config checks
  void getApp;
}
