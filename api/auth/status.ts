import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  canIssueSetupNonce,
  clearSessionCookie,
  createFirestoreAuthStore,
  extractAuthFromRequest,
  hasConfiguredSessionSecret,
  mintFirebaseOwnerToken,
  setNoStoreHeaders,
  setSetupNonceCookie,
  verifyActiveSession,
} from '../_lib/auth.js';
import { isFirebaseAdminConfigured } from '../_lib/firebaseAdmin.js';

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  setNoStoreHeaders(res);
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  if (!isFirebaseAdminConfigured()) {
    res.status(503).json({
      error:
        'Firebase Admin SDK is not configured on Vercel. Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY.',
    });
    return;
  }

  try {
    const store = createFirestoreAuthStore();
    const authRecord = await store.getAuthRecord();
    const configured = Boolean(authRecord);
    const sessionSecretReady = hasConfiguredSessionSecret();
    const { token } = extractAuthFromRequest(req);

    let authenticated = false;
    let firebaseCustomToken: string | null = null;
    let sessionEpoch: number | undefined;

    if (configured && token) {
      const check = await verifyActiveSession(token, store);
      if (check.valid) {
        authenticated = true;
        sessionEpoch = check.authRecord.sessionEpoch;
        firebaseCustomToken = await mintFirebaseOwnerToken(
          store,
          check.authRecord.sessionEpoch,
          check.payload.jti
        );
      } else {
        // Clear stale or revoked cookie cleanly
        clearSessionCookie(req, res);
      }
    } else if (!configured && sessionSecretReady && canIssueSetupNonce(req)) {
      // Bind first-time passcode claim to a short-lived HttpOnly SameSite=Strict setup nonce
      setSetupNonceCookie(req, res);
    }

    res.status(200).json({
      configured,
      authSource: configured ? 'claimed' : 'unconfigured',
      authenticated,
      sessionSecretConfigured: sessionSecretReady,
      ...(authenticated ? { firebaseCustomToken, sessionEpoch } : {}),
    });
  } catch {
    res.status(500).json({
      error: 'Unable to check authentication status.',
    });
  }
}
