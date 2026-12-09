import { getApp, getApps, initializeApp, type FirebaseApp, type FirebaseOptions } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore, type Firestore } from 'firebase/firestore';
import { getStorage, type FirebaseStorage } from 'firebase/storage';
import { getAnalytics, isSupported as isAnalyticsSupported, type Analytics } from 'firebase/analytics';

/**
 * Centralized Firebase client module for MyQuiz AI.
 *
 * Uses the user's dedicated Firebase / GCP project (`quiz-754ff`, project number `384905498523`)
 * for Firebase Authentication, Cloud Firestore, optional Firebase Storage, and Google Workspace
 * OAuth (Google Docs Sync + Google Drive Picker).
 *
 * Kept strictly separate from:
 *  - SQLite (`data/myquiz.db`), which remains the primary database.
 *  - MyQuiz AI passcode authentication (`server/auth.ts`).
 *  - Gemini OCR (`server/geminiConfig.ts`), which uses the server-side `GeminiAPIKey` secret.
 */
export const FIREBASE_PROJECT_ID = 'quiz-754ff';
export const FIREBASE_PROJECT_NUMBER = '384905498523';
const PRIMARY_APP_NAME = '[DEFAULT]';

const PLACEHOLDER_KEYS = new Set([
  '',
  'YOUR_FIREBASE_API_KEY',
  'MY_FIREBASE_API_KEY',
  'REPLACE_WITH_FIREBASE_API_KEY',
]);

function readWebApiKey(): string {
  const raw =
    typeof import.meta !== 'undefined' && import.meta.env
      ? String(import.meta.env.VITE_FIREBASE_API_KEY ?? '').trim()
      : '';
  return PLACEHOLDER_KEYS.has(raw) ? '' : raw;
}

export const firebaseConfig: FirebaseOptions = {
  apiKey: readWebApiKey(),
  authDomain: 'quiz-754ff.firebaseapp.com',
  projectId: FIREBASE_PROJECT_ID,
  storageBucket: 'quiz-754ff.firebasestorage.app',
  messagingSenderId: FIREBASE_PROJECT_NUMBER,
  appId: '1:384905498523:web:f42da105c84621f7f85b3e',
  measurementId: 'G-NFXFM7VZDR',
};

export interface FirebaseConfigValidation {
  configured: boolean;
  projectId: string;
  missingFields: string[];
}

export function validateFirebaseClientConfig(
  cfg: FirebaseOptions = firebaseConfig
): FirebaseConfigValidation {
  const missing: string[] = [];
  if (!cfg.apiKey || PLACEHOLDER_KEYS.has(cfg.apiKey)) {
    missing.push('apiKey (set VITE_FIREBASE_API_KEY)');
  }
  if (!cfg.authDomain) missing.push('authDomain');
  if (!cfg.projectId) missing.push('projectId');
  if (!cfg.appId) missing.push('appId');
  return {
    configured: missing.length === 0,
    projectId: cfg.projectId || FIREBASE_PROJECT_ID,
    missingFields: missing,
  };
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let cachedDb: Firestore | null = null;
let cachedStorage: FirebaseStorage | null = null;
let cachedAnalyticsPromise: Promise<Analytics | null> | null = null;

/**
 * Initializes the primary `quiz-754ff` Firebase app at most once using
 * `getApps()` / `getApp()` protection. Returns `null` safely if `VITE_FIREBASE_API_KEY`
 * has not been supplied yet so SQLite and existing features never break.
 */
export function getFirebaseApp(): FirebaseApp | null {
  if (cachedApp) return cachedApp;
  const validation = validateFirebaseClientConfig();
  if (!validation.configured) {
    return null;
  }

  const existingDefault = getApps().find((a) => a.name === PRIMARY_APP_NAME);
  if (existingDefault) {
    if (existingDefault.options.projectId !== FIREBASE_PROJECT_ID) {
      throw new Error(
        `Firebase project mismatch: default app is bound to "${existingDefault.options.projectId ?? 'unknown'}" instead of "${FIREBASE_PROJECT_ID}".`
      );
    }
    cachedApp = existingDefault;
    return cachedApp;
  }

  cachedApp = initializeApp(firebaseConfig);
  return cachedApp;
}

export function getFirebaseAuth(): Auth | null {
  if (cachedAuth) return cachedAuth;
  const app = getFirebaseApp();
  if (!app) return null;
  cachedAuth = getAuth(app);
  return cachedAuth;
}

export function getFirestoreDb(): Firestore | null {
  if (cachedDb) return cachedDb;
  const app = getFirebaseApp();
  if (!app) return null;
  cachedDb = getFirestore(app);
  return cachedDb;
}

/**
 * Firebase Storage instance (strictly optional and lazy — not initialized at startup
 * until Storage is manually enabled in the Firebase Console and explicitly requested).
 */
export function getFirebaseStorage(): FirebaseStorage | null {
  if (cachedStorage) return cachedStorage;
  const app = getFirebaseApp();
  if (!app) return null;
  cachedStorage = getStorage(app);
  return cachedStorage;
}

/**
 * Initializes Firebase Analytics strictly in supported browser environments.
 * Safe in SSR, headless previews, and browsers where Analytics is blocked.
 */
export function getFirebaseAnalytics(): Promise<Analytics | null> {
  if (cachedAnalyticsPromise) return cachedAnalyticsPromise;

  cachedAnalyticsPromise = (async () => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return null;
    }
    const app = getFirebaseApp();
    if (!app || !firebaseConfig.measurementId) {
      return null;
    }
    try {
      const supported = await isAnalyticsSupported();
      if (!supported) return null;
      return getAnalytics(app);
    } catch {
      return null;
    }
  })();

  return cachedAnalyticsPromise;
}

// Activate primary Firebase app, Auth, and Firestore once (Storage remains lazy/optional)
export const firebaseApp: FirebaseApp | null = getFirebaseApp();
export const firebaseAuth: Auth | null = getFirebaseAuth();
export const firestoreDb: Firestore | null = getFirestoreDb();
export const firebaseStorage: FirebaseStorage | null = null;

/**
 * Non-secret runtime metadata for verifying project isolation (`quiz-754ff`).
 * Never returns API keys or credentials.
 */
export function getFirebaseRuntimeMetadata(): {
  appName: string;
  expectedProjectId: string;
  actualProjectId: string | null;
  authDomain: string | null;
  storageBucket: string | null;
  configured: boolean;
  initialized: boolean;
  projectIdMatches: boolean;
  authReady: boolean;
  firestoreReady: boolean;
  storageOptionalDeferred: boolean;
} {
  const validation = validateFirebaseClientConfig();
  const app = getFirebaseApp();
  const auth = getFirebaseAuth();
  const db = getFirestoreDb();
  const actualProjectId = app?.options.projectId ?? null;
  return {
    appName: app?.name ?? PRIMARY_APP_NAME,
    expectedProjectId: FIREBASE_PROJECT_ID,
    actualProjectId,
    authDomain: app?.options.authDomain ?? null,
    storageBucket: app?.options.storageBucket ?? null,
    configured: validation.configured,
    initialized: Boolean(app),
    projectIdMatches: actualProjectId === FIREBASE_PROJECT_ID,
    authReady: Boolean(auth),
    firestoreReady: Boolean(db),
    storageOptionalDeferred: cachedStorage === null,
  };
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const currentUser = getFirebaseAuth()?.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: currentUser?.uid,
      email: currentUser?.email,
      emailVerified: currentUser?.emailVerified,
      isAnonymous: currentUser?.isAnonymous,
      tenantId: currentUser?.tenantId,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  throw new Error(JSON.stringify(errInfo));
}

export interface FirebaseClientHealthReport {
  configured: boolean;
  initialized: boolean;
  expectedProjectId: string;
  actualProjectId: string | null;
  projectIdMatches: boolean;
  missingFields: string[];
  authReady: boolean;
  firestoreStatus: 'reachable_open' | 'reachable_rules_enforced' | 'offline_or_unreachable' | 'not_configured';
  storageOptionalConfigured: boolean;
  analyticsSupported: boolean;
  detail: string;
}

/**
 * Verifies the active Firebase client configuration, project ID match (`quiz-754ff`),
 * Firestore server reachability via `getDocFromServer`, and browser Analytics support.
 * Never writes production data.
 */
export async function runFirebaseClientHealthCheck(): Promise<FirebaseClientHealthReport> {
  const validation = validateFirebaseClientConfig();
  if (!validation.configured) {
    return {
      configured: false,
      initialized: false,
      expectedProjectId: FIREBASE_PROJECT_ID,
      actualProjectId: null,
      projectIdMatches: false,
      missingFields: validation.missingFields,
      authReady: false,
      firestoreStatus: 'not_configured',
      storageOptionalConfigured: false,
      analyticsSupported: false,
      detail: `Missing required Firebase client config: ${validation.missingFields.join(', ')}. SQLite remains active.`,
    };
  }

  const app = getFirebaseApp();
  const auth = getFirebaseAuth();
  const db = getFirestoreDb();
  const actualProjectId = app?.options.projectId ?? null;
  const projectIdMatches = actualProjectId === FIREBASE_PROJECT_ID;

  let firestoreStatus: FirebaseClientHealthReport['firestoreStatus'] = 'offline_or_unreachable';
  let detail = '';

  if (db) {
    try {
      await getDocFromServer(doc(db, '_health_check', 'ping'));
      firestoreStatus = 'reachable_open';
      detail = 'Connected to Firestore (default) on project quiz-754ff.';
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code = (err as { code?: string })?.code ?? '';
      if (code === 'permission-denied' || msg.toLowerCase().includes('missing or insufficient permissions')) {
        firestoreStatus = 'reachable_rules_enforced';
        detail = 'Firestore (default) on quiz-754ff is reachable and deny-by-default security rules are active.';
      } else {
        firestoreStatus = 'offline_or_unreachable';
        detail = `Firestore connection check failed: ${msg}`;
      }
    }
  }

  let analyticsSupported = false;
  if (typeof window !== 'undefined') {
    try {
      analyticsSupported = await isAnalyticsSupported();
    } catch {
      analyticsSupported = false;
    }
  }

  return {
    configured: true,
    initialized: Boolean(app),
    expectedProjectId: FIREBASE_PROJECT_ID,
    actualProjectId,
    projectIdMatches,
    missingFields: [],
    authReady: Boolean(auth),
    firestoreStatus,
    storageOptionalConfigured: cachedStorage !== null,
    analyticsSupported,
    detail,
  };
}
