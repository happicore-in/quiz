import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  readJsonBody,
  requireAuthenticatedRequest,
  setNoStoreHeaders,
} from '../../_lib/auth.js';
import { isFirebaseAdminConfigured } from '../../_lib/firebaseAdmin.js';
import {
  createFirestoreQuestionStore,
  upsertPaperToFirestoreService,
  type PaperImportPayload,
} from '../../_lib/questionStore.js';

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  setNoStoreHeaders(res);
  if (req.method !== 'PUT') {
    res.setHeader('Allow', 'PUT');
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
    const auth = await requireAuthenticatedRequest(req, res);
    if (!auth) return;

    const rawId = req.query?.id;
    const paperId = Array.isArray(rawId) ? rawId[0] : typeof rawId === 'string' ? rawId : '';
    if (!paperId) {
      res.status(400).json({ error: 'Paper ID is required.' });
      return;
    }

    const payload = readJsonBody(req) as PaperImportPayload;
    const repo = createFirestoreQuestionStore();
    const result = await upsertPaperToFirestoreService(paperId, payload, repo);

    if (!result.ok) {
      res.status(result.statusCode).json({ error: result.error });
      return;
    }

    res.status(result.statusCode).json(result.data);
  } catch {
    res.status(500).json({ error: 'Failed to update question paper.' });
  }
}
