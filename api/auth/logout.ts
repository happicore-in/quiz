import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  clearSessionCookie,
  createFirestoreAuthStore,
  extractAuthFromRequest,
  hasValidCsrfCheck,
  logoutSessionService,
  setNoStoreHeaders,
} from '../_lib/auth.js';
import { isFirebaseAdminConfigured } from '../_lib/firebaseAdmin.js';

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  const { token, source } = extractAuthFromRequest(req);
  if (source === 'cookie' && !hasValidCsrfCheck(req)) {
    res.status(403).json({ error: 'CSRF check failed for cookie-authenticated logout request.' });
    return;
  }

  try {
    if (token && isFirebaseAdminConfigured()) {
      const store = createFirestoreAuthStore();
      await logoutSessionService(token, store);
    }
  } catch {
    // Always clear cookie even if upstream revocation call fails
  } finally {
    clearSessionCookie(req, res);
  }

  res.status(200).json({ ok: true });
}
