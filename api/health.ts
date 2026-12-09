import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getFirebaseAdminStatus } from './_lib/firebaseAdmin.js';
import { hasConfiguredSessionSecret, setNoStoreHeaders } from './_lib/auth.js';

export default function handler(req: VercelRequest, res: VercelResponse): void {
  setNoStoreHeaders(res);
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  const fb = getFirebaseAdminStatus();
  res.status(200).json({
    ok: true,
    runtime: 'vercel-serverless',
    firebase: {
      configured: fb.configured,
      projectId: fb.projectMatchesExpected ? fb.projectId : 'mismatch',
      projectMatchesExpected: fb.projectMatchesExpected,
    },
    sessionSecretConfigured: hasConfiguredSessionSecret(),
  });
}
