import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  FIREBASE_PROJECT_ID,
  FIREBASE_PROJECT_NUMBER,
  firebaseConfig,
  getFirebaseAuth,
} from './firebase.ts';

/**
 * Google Workspace OAuth (Google Docs + Google Drive Picker) for MyQuiz AI.
 *
 * Reuses the single modular Firebase Auth instance for project `quiz-754ff`
 * (`authDomain: quiz-754ff.firebaseapp.com`, project number `384905498523`).
 * Does NOT import `firebase-applet-config.json` or initialize any secondary
 * Firebase project.
 *
 * Kept strictly separate from MyQuiz AI's private passcode authentication (`server/auth.ts`).
 */

// Google OAuth access tokens typically expire in 60 minutes; proactively expire at 55 minutes.
const ACCESS_TOKEN_LIFETIME_MS = 55 * 60 * 1000;

export const GOOGLE_WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
  'https://www.googleapis.com/auth/documents.readonly',
] as const;

function resolveQuizFirebaseAuth(): Auth | null {
  const auth = getFirebaseAuth();
  if (!auth) return null;
  if (auth.app.options.projectId !== FIREBASE_PROJECT_ID) {
    throw new Error(
      `Google OAuth project mismatch: expected "${FIREBASE_PROJECT_ID}" but received "${auth.app.options.projectId ?? 'unknown'}".`
    );
  }
  return auth;
}

// Keep OAuth access token strictly in browser memory — never in localStorage, sessionStorage, SQLite, or Firestore.
let cachedAccessToken: string | null = null;
let cachedTokenExpiresAt: number | null = null;
let isSigningIn = false;

function buildProvider(forceConsent = false): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of GOOGLE_WORKSPACE_SCOPES) {
    provider.addScope(scope);
  }
  if (forceConsent) {
    provider.setCustomParameters({ prompt: 'select_account consent' });
  }
  return provider;
}

export function isGoogleTokenExpired(): boolean {
  if (!cachedAccessToken || !cachedTokenExpiresAt) return true;
  return Date.now() >= cachedTokenExpiresAt;
}

export function getGoogleTokenExpiresAt(): number | null {
  if (isGoogleTokenExpired()) return null;
  return cachedTokenExpiresAt;
}

export interface GoogleConnectionState {
  connected: boolean;
  hasAccessToken: boolean;
  tokenExpired: boolean;
  tokenExpiresAt: number | null;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
}

export function getGoogleConnectionState(
  user: User | null = resolveQuizFirebaseAuth()?.currentUser ?? null
): GoogleConnectionState {
  const expired = Boolean(cachedAccessToken && cachedTokenExpiresAt && Date.now() >= cachedTokenExpiresAt);
  if (expired) {
    cachedAccessToken = null;
    cachedTokenExpiresAt = null;
  }
  const hasValidToken = Boolean(cachedAccessToken && cachedTokenExpiresAt && Date.now() < cachedTokenExpiresAt);
  const connected = Boolean(user && hasValidToken);
  return {
    connected,
    hasAccessToken: hasValidToken,
    tokenExpired: expired,
    tokenExpiresAt: hasValidToken ? cachedTokenExpiresAt : null,
    email: user?.email ?? null,
    displayName: user?.displayName ?? null,
    photoURL: user?.photoURL ?? null,
  };
}

export function getGoogleWorkspaceOAuthMetadata(): {
  oauthProjectId: string;
  oauthProjectNumber: string;
  authDomain: string;
  configured: boolean;
  scopes: readonly string[];
} {
  const auth = resolveQuizFirebaseAuth();
  return {
    oauthProjectId: auth?.app.options.projectId ?? FIREBASE_PROJECT_ID,
    oauthProjectNumber: String(auth?.app.options.messagingSenderId ?? FIREBASE_PROJECT_NUMBER),
    authDomain: String(auth?.app.options.authDomain ?? firebaseConfig.authDomain ?? ''),
    configured: Boolean(auth),
    scopes: GOOGLE_WORKSPACE_SCOPES,
  };
}

export function initGoogleWorkspaceAuth(
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: (user: User | null) => void
): () => void {
  const auth = resolveQuizFirebaseAuth();
  if (!auth) {
    cachedAccessToken = null;
    cachedTokenExpiresAt = null;
    onAuthFailure?.(null);
    return () => {};
  }

  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      const validToken = getGoogleAccessToken();
      if (validToken) {
        onAuthSuccess?.(user, validToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        cachedTokenExpiresAt = null;
        onAuthFailure?.(user);
      }
    } else {
      cachedAccessToken = null;
      cachedTokenExpiresAt = null;
      onAuthFailure?.(null);
    }
  });
}

export async function googleWorkspaceSignIn(
  forceConsent = false
): Promise<{ user: User; accessToken: string }> {
  const auth = resolveQuizFirebaseAuth();
  if (!auth) {
    throw new Error(
      `Firebase Auth for project "${FIREBASE_PROJECT_ID}" is not configured. Ensure VITE_FIREBASE_API_KEY is set in environment variables.`
    );
  }

  try {
    isSigningIn = true;
    const provider = buildProvider(forceConsent);
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Google sign-in succeeded, but no access token was returned. Please try reconnecting.');
    }
    cachedAccessToken = credential.accessToken;
    cachedTokenExpiresAt = Date.now() + ACCESS_TOKEN_LIFETIME_MS;
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
}

export function getGoogleAccessToken(): string | null {
  if (!cachedAccessToken || !cachedTokenExpiresAt) {
    return null;
  }
  if (Date.now() >= cachedTokenExpiresAt) {
    cachedAccessToken = null;
    cachedTokenExpiresAt = null;
    return null;
  }
  return cachedAccessToken;
}

export function clearCachedGoogleToken(): void {
  cachedAccessToken = null;
  cachedTokenExpiresAt = null;
}

export async function googleWorkspaceDisconnect(): Promise<void> {
  cachedAccessToken = null;
  cachedTokenExpiresAt = null;
  const auth = resolveQuizFirebaseAuth();
  if (auth) {
    await auth.signOut();
  }
}
