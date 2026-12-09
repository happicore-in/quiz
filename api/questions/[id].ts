import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { Question } from '../../src/types.js';
import {
  readJsonBody,
  requireAuthenticatedRequest,
  setNoStoreHeaders,
} from '../_lib/auth.js';
import { isFirebaseAdminConfigured } from '../_lib/firebaseAdmin.js';
import {
  createFirestoreQuestionStore,
  deleteQuestionInFirestoreService,
  updateQuestionInFirestoreService,
} from '../_lib/questionStore.js';

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  setNoStoreHeaders(res);
  if (req.method !== 'PATCH' && req.method !== 'DELETE') {
    res.setHeader('Allow', 'PATCH, DELETE');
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
    const questionId = Array.isArray(rawId) ? rawId[0] : typeof rawId === 'string' ? rawId : '';
    if (!questionId) {
      res.status(400).json({ error: 'Question ID is required.' });
      return;
    }

    const repo = createFirestoreQuestionStore();

    if (req.method === 'PATCH') {
      const body = readJsonBody<Partial<Question>>(req);
      const result = await updateQuestionInFirestoreService(questionId, body, repo);
      if (!result.ok) {
        res.status(result.statusCode).json({ error: result.error });
        return;
      }
      res.status(200).json(result.question);
      return;
    }

    const delResult = await deleteQuestionInFirestoreService(questionId, repo);
    if (!delResult.ok) {
      res.status(delResult.statusCode).json({ error: delResult.error });
      return;
    }
    res.status(200).json({ ok: true });
  } catch {
    res.status(500).json({
      error: req.method === 'DELETE' ? 'Failed to delete question.' : 'Failed to update question.',
    });
  }
}
