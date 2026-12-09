import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  inMemoryPersistence,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  type Auth,
} from 'firebase/auth';
import {
  FIREBASE_PROJECT_ID,
  FIREBASE_PROJECT_NUMBER,
  firebaseConfig,
  validateFirebaseClientConfig,
} from './firebase.ts';

/**
 * Google Workspace OAuth (Google Docs + Google Drive Picker) for MyQuiz AI.
 *
 * CRITICAL AUTH ISOLATION:
 * The default Firebase Auth instance (`[DEFAULT]`) is exclusively reserved for
 * the MyQuiz AI owner Custom Token session (`myquiz_owner`) that backs real-time
 * Firestore `onSnapshot` listeners. This module NEVER signs into or signs out of
 * the `[DEFAULT]` Firebase Auth instance.
 *
 * Mode 1 (Preferred — Google Identity Services / GIS):
 *   When `VITE_GOOGLE_OAUTH_CLIENT_ID` is configured, uses the official GIS OAuth 2.0
 *   Token Client (`google.accounts.oauth2.initTokenClient`) completely independent
 *   of Firebase Auth.
 *
 * Mode 2 (Fallback — Isolated Secondary Firebase Auth App on `quiz-754ff`):
 *   When `VITE_GOOGLE_OAUTH_CLIENT_ID` is not set, reuses the existing `quiz-754ff`
 *   Firebase Google Auth provider via a dedicated named Firebase App
 *   (`myquiz-google-docs-oauth`) with `inMemoryPersistence` so the `[DEFAULT]`
 *   Firestore session is never overwritten or signed out.
 */

// Google OAuth access tokens typically expire in 60 minutes; proactively expire at 55 minutes.
const ACCESS_TOKEN_LIFETIME_MS = 55 * 60 * 1000;
const ISOLATED_GOOGLE_APP_NAME = 'myquiz-google-docs-oauth';
const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';

const PLACEHOLDER_CLIENT_IDS = new Set([
  '',
  'YOUR_GOOGLE_OAUTH_CLIENT_ID',
  'REPLACE_WITH_GOOGLE_OAUTH_CLIENT_ID',
]);

export const GOOGLE_WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
  'https://www.googleapis.com/auth/documents.readonly',
] as const;

export interface GoogleAccountProfile {
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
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

interface GisTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

interface GisWindow extends Window {
  google?: {
    accounts?: {
      oauth2?: {
        initTokenClient: (config: {
          client_id: string;
          scope: string;
          callback: (response: GisTokenResponse) => void;
          error_callback?: (error: { type?: string; message?: string }) => void;
        }) => GisTokenClient;
        revoke?: (token: string, done?: () => void) => void;
      };
    };
  };
}

function readGisClientId(): string {
  const raw =
    typeof import.meta !== 'undefined' && import.meta.env
      ? String(import.meta.env.VITE_GOOGLE_OAUTH_CLIENT_ID ?? '').trim()
      : '';
  return PLACEHOLDER_CLIENT_IDS.has(raw) ? '' : raw;
}

// Keep OAuth access token and profile strictly in browser memory — never in localStorage, sessionStorage, SQLite, or Firestore.
let cachedAccessToken: string | null = null;
let cachedTokenExpiresAt: number | null = null;
let cachedProfile: GoogleAccountProfile | null = null;
let isSigningIn = false;

let isolatedGoogleApp: FirebaseApp | null = null;
let isolatedGoogleAuth: Auth | null = null;
let isolatedPersistenceConfigured = false;
let gisLoaderPromise: Promise<void> | null = null;

type AuthStateListener = (user: GoogleAccountProfile | null, token: string | null) => void;
const stateListeners = new Set<AuthStateListener>();

function notifyListeners(): void {
  const token = getGoogleAccessToken();
  const profile = token ? cachedProfile : null;
  for (const listener of stateListeners) {
    listener(profile, token);
  }
}

function resolveIsolatedGoogleFirebaseAuth(): Auth | null {
  if (isolatedGoogleAuth) return isolatedGoogleAuth;
  const validation = validateFirebaseClientConfig();
  if (!validation.configured) return null;

  const existing = getApps().find((a) => a.name === ISOLATED_GOOGLE_APP_NAME);
  if (existing) {
    if (existing.options.projectId !== FIREBASE_PROJECT_ID) {
      throw new Error(
        `Google OAuth project mismatch: expected "${FIREBASE_PROJECT_ID}" but received "${existing.options.projectId ?? 'unknown'}".`
      );
    }
    isolatedGoogleApp = existing;
  } else {
    isolatedGoogleApp = initializeApp(firebaseConfig, ISOLATED_GOOGLE_APP_NAME);
  }

  isolatedGoogleAuth = getAuth(isolatedGoogleApp);
  if (!isolatedPersistenceConfigured) {
    isolatedPersistenceConfigured = true;
    void setPersistence(isolatedGoogleAuth, inMemoryPersistence).catch(() => {
      // Non-fatal in non-browser/test environments
    });
  }
  return isolatedGoogleAuth;
}

function ensureGisScriptLoaded(): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Google Identity Services requires a browser environment.'));
  }

  const win = window as unknown as GisWindow;
  if (win.google?.accounts?.oauth2?.initTokenClient) {
    return Promise.resolve();
  }

  if (gisLoaderPromise) return gisLoaderPromise;

  gisLoaderPromise = new Promise<void>((resolve, reject) => {
    const finish = () => {
      if ((window as unknown as GisWindow).google?.accounts?.oauth2?.initTokenClient) {
        resolve();
      } else {
        gisLoaderPromise = null;
        reject(new Error('Google Identity Services script loaded, but OAuth client is unavailable.'));
      }
    };

    const existing = document.querySelector<HTMLScriptElement>(`script[src="${GIS_SCRIPT_URL}"]`);
    if (existing) {
      existing.addEventListener('load', finish, { once: true });
      existing.addEventListener(
        'error',
        () => {
          gisLoaderPromise = null;
          reject(new Error('Unable to load Google Identity Services script. Check your network connection.'));
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = finish;
    script.onerror = () => {
      gisLoaderPromise = null;
      reject(new Error('Unable to load Google Identity Services script. Check your network connection.'));
    };
    document.head.appendChild(script);
  });

  return gisLoaderPromise;
}

async function fetchGoogleProfileFromDriveAbout(accessToken: string): Promise<GoogleAccountProfile> {
  try {
    const resp = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress,photoLink)', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!resp.ok) {
      return { email: null, displayName: 'Google Account', photoURL: null };
    }
    const data = (await resp.json()) as {
      user?: { displayName?: string; emailAddress?: string; photoLink?: string };
    };
    return {
      email: data.user?.emailAddress ?? null,
      displayName: data.user?.displayName ?? data.user?.emailAddress ?? 'Google Account',
      photoURL: data.user?.photoLink ?? null,
    };
  } catch {
    return { email: null, displayName: 'Google Account', photoURL: null };
  }
}

async function signInWithGis(
  clientId: string,
  forceConsent: boolean
): Promise<{ user: GoogleAccountProfile; accessToken: string }> {
  await ensureGisScriptLoaded();
  const oauth2 = (window as unknown as GisWindow).google?.accounts?.oauth2;
  if (!oauth2?.initTokenClient) {
    throw new Error('Google Identity Services OAuth client is unavailable.');
  }

  const tokenResp = await new Promise<GisTokenResponse>((resolve, reject) => {
    const tokenClient = oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_WORKSPACE_SCOPES.join(' '),
      callback: (response) => {
        if (response.error) {
          reject(new Error(response.error_description || response.error));
          return;
        }
        if (!response.access_token) {
          reject(new Error('Google sign-in succeeded, but no access token was returned. Please try reconnecting.'));
          return;
        }
        resolve(response);
      },
      error_callback: (err) => {
        if (err?.type === 'popup_closed') {
          reject(new Error('popup-closed-by-user'));
          return;
        }
        reject(new Error(err?.message || 'Google sign-in popup could not be completed.'));
      },
    });

    tokenClient.requestAccessToken({
      prompt: forceConsent ? 'select_account consent' : 'select_account',
    });
  });

  const accessToken = tokenResp.access_token!;
  const expiresInMs =
    typeof tokenResp.expires_in === 'number' && tokenResp.expires_in > 120
      ? Math.min((tokenResp.expires_in - 120) * 1000, ACCESS_TOKEN_LIFETIME_MS)
      : ACCESS_TOKEN_LIFETIME_MS;

  const profile = await fetchGoogleProfileFromDriveAbout(accessToken);
  cachedAccessToken = accessToken;
  cachedTokenExpiresAt = Date.now() + expiresInMs;
  cachedProfile = profile;
  notifyListeners();
  return { user: profile, accessToken };
}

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

export function getGoogleConnectionState(
  user: GoogleAccountProfile | null = cachedProfile
): GoogleConnectionState {
  const expired = Boolean(cachedAccessToken && cachedTokenExpiresAt && Date.now() >= cachedTokenExpiresAt);
  if (expired) {
    cachedAccessToken = null;
    cachedTokenExpiresAt = null;
  }
  const hasValidToken = Boolean(cachedAccessToken && cachedTokenExpiresAt && Date.now() < cachedTokenExpiresAt);
  const resolvedProfile = user ?? cachedProfile;
  const connected = Boolean(hasValidToken);
  return {
    connected,
    hasAccessToken: hasValidToken,
    tokenExpired: expired,
    tokenExpiresAt: hasValidToken ? cachedTokenExpiresAt : null,
    email: resolvedProfile?.email ?? null,
    displayName: resolvedProfile?.displayName ?? null,
    photoURL: resolvedProfile?.photoURL ?? null,
  };
}

export function getGoogleWorkspaceOAuthMetadata(): {
  mode: 'gis' | 'isolated_firebase_google';
  oauthProjectId: string;
  oauthProjectNumber: string;
  authDomain: string;
  configured: boolean;
  scopes: readonly string[];
} {
  const gisClientId = readGisClientId();
  if (gisClientId) {
    return {
      mode: 'gis',
      oauthProjectId: FIREBASE_PROJECT_ID,
      oauthProjectNumber: FIREBASE_PROJECT_NUMBER,
      authDomain: String(firebaseConfig.authDomain ?? ''),
      configured: true,
      scopes: GOOGLE_WORKSPACE_SCOPES,
    };
  }
  const validation = validateFirebaseClientConfig();
  return {
    mode: 'isolated_firebase_google',
    oauthProjectId: FIREBASE_PROJECT_ID,
    oauthProjectNumber: FIREBASE_PROJECT_NUMBER,
    authDomain: String(firebaseConfig.authDomain ?? ''),
    configured: validation.configured,
    scopes: GOOGLE_WORKSPACE_SCOPES,
  };
}

export function initGoogleWorkspaceAuth(
  onAuthSuccess?: (user: GoogleAccountProfile, token: string) => void,
  onAuthFailure?: (user: GoogleAccountProfile | null) => void
): () => void {
  const listener: AuthStateListener = (profile, token) => {
    if (token && profile) {
      onAuthSuccess?.(profile, token);
    } else if (!isSigningIn) {
      onAuthFailure?.(profile);
    }
  };
  stateListeners.add(listener);

  // Immediately sync caller with current in-memory Google token state
  const currentToken = getGoogleAccessToken();
  if (currentToken && cachedProfile) {
    onAuthSuccess?.(cachedProfile, currentToken);
  } else {
    onAuthFailure?.(cachedProfile);
  }

  // If using isolated secondary Firebase Auth fallback, observe its auth state (never [DEFAULT])
  let unsubSecondary: (() => void) | null = null;
  if (!readGisClientId()) {
    const auth = resolveIsolatedGoogleFirebaseAuth();
    if (auth) {
      unsubSecondary = onAuthStateChanged(auth, (user) => {
        if (user) {
          const profile: GoogleAccountProfile = {
            email: user.email,
            displayName: user.displayName,
            photoURL: user.photoURL,
          };
          cachedProfile = profile;
          const validToken = getGoogleAccessToken();
          if (validToken) {
            onAuthSuccess?.(profile, validToken);
          } else if (!isSigningIn) {
            cachedAccessToken = null;
            cachedTokenExpiresAt = null;
            onAuthFailure?.(profile);
          }
        } else {
          cachedAccessToken = null;
          cachedTokenExpiresAt = null;
          cachedProfile = null;
          onAuthFailure?.(null);
        }
      });
    }
  }

  return () => {
    stateListeners.delete(listener);
    if (unsubSecondary) unsubSecondary();
  };
}

export async function googleWorkspaceSignIn(
  forceConsent = false
): Promise<{ user: GoogleAccountProfile; accessToken: string }> {
  const gisClientId = readGisClientId();
  if (gisClientId) {
    try {
      isSigningIn = true;
      return await signInWithGis(gisClientId, forceConsent);
    } finally {
      isSigningIn = false;
    }
  }

  const auth = resolveIsolatedGoogleFirebaseAuth();
  if (!auth) {
    throw new Error(
      `Google Docs OAuth is not configured. Set VITE_GOOGLE_OAUTH_CLIENT_ID (recommended) or VITE_FIREBASE_API_KEY for project "${FIREBASE_PROJECT_ID}".`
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
    const profile: GoogleAccountProfile = {
      email: result.user.email,
      displayName: result.user.displayName,
      photoURL: result.user.photoURL,
    };
    cachedAccessToken = credential.accessToken;
    cachedTokenExpiresAt = Date.now() + ACCESS_TOKEN_LIFETIME_MS;
    cachedProfile = profile;
    notifyListeners();
    return { user: profile, accessToken: cachedAccessToken };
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
  notifyListeners();
}

export async function googleWorkspaceDisconnect(): Promise<void> {
  const tokenToRevoke = cachedAccessToken;
  cachedAccessToken = null;
  cachedTokenExpiresAt = null;
  cachedProfile = null;

  if (tokenToRevoke && typeof window !== 'undefined') {
    const revoke = (window as unknown as GisWindow).google?.accounts?.oauth2?.revoke;
    if (typeof revoke === 'function') {
      try {
        await new Promise<void>((resolve) => revoke(tokenToRevoke, () => resolve()));
      } catch {
        // Non-fatal
      }
    }
  }

  // Only sign out of the isolated Google Docs auth app — NEVER touch [DEFAULT] myquiz_owner auth
  if (isolatedGoogleAuth) {
    try {
      await isolatedGoogleAuth.signOut();
    } catch {
      // Non-fatal
    }
  }

  notifyListeners();
}
