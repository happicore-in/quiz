import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  changePasscodeService,
  createFirestoreAuthStore,
  readJsonBody,
  requireAuthenticatedRequest,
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

  try {
    const store = createFirestoreAuthStore();
    const auth = await requireAuthenticatedRequest(req, res, store);
    if (!auth) return;

    const body = readJsonBody<{ currentPasscode?: string; nextPasscode?: string }>(req);
    if (typeof body.currentPasscode !== 'string' || typeof body.nextPasscode !== 'string') {
      res.status(400).json({ error: 'Current and new passcodes are required.' });
      return;
    }

    const result = await changePasscodeService(body.currentPasscode, body.nextPasscode, store);
    if (!result.ok) {
      res.status(result.statusCode).json({ error: result.error });
      return;
    }

    setSessionCookie(req, res, result.token);
    res.status(200).json({
      ok: true,
      token: result.token,
      firebaseCustomToken: result.firebaseCustomToken,
      sessionEpoch: result.sessionEpoch,
    });
  } catch {
    res.status(500).json({
      error: 'Unable to update passcode.',
    });
  }
}
