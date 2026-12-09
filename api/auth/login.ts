import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  createFirestoreAuthStore,
  hasValidCsrfCheck,
  loginWithPasscodeService,
  readJsonBody,
  setNoStoreHeaders,
  setSessionCookie,
} from '../_lib/auth.js';
import { isFirebaseAdminConfigured } from '../_lib/firebaseAdmin.js';

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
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

  if (!hasValidCsrfCheck(req)) {
    res.status(403).json({ error: 'Cross-site login request rejected.' });
    return;
  }

  try {
    const body = readJsonBody<{ passcode?: string }>(req);
    if (typeof body.passcode !== 'string') {
      res.status(400).json({ error: 'Passcode is required.' });
      return;
    }

    const store = createFirestoreAuthStore();
    const result = await loginWithPasscodeService(body.passcode, store);
    if (!result.ok) {
      res.status(result.statusCode).json({ error: result.error });
      return;
    }

    setSessionCookie(req, res, result.token);
    res.status(200).json({
      token: result.token,
      firebaseCustomToken: result.firebaseCustomToken,
      sessionEpoch: result.sessionEpoch,
    });
  } catch {
    res.status(500).json({
      error: 'Unable to verify passcode.',
    });
  }
}
