import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  readJsonBody,
  requireAuthenticatedRequest,
  setNoStoreHeaders,
} from '../_lib/auth.js';
import { isFirebaseAdminConfigured } from '../_lib/firebaseAdmin.js';
import {
  createFirestoreQuestionStore,
  extractQuestionsFromTextService,
} from '../_lib/questionStore.js';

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
    const auth = await requireAuthenticatedRequest(req, res);
    if (!auth) return;

    const body = readJsonBody<{
      mode?: string;
      text?: string;
      skipAiFallback?: boolean;
      sequentialRenumber?: boolean;
    }>(req);

    if (body.mode === 'images') {
      res.status(400).json({
        error: 'Image OCR extraction is not enabled in this deployment. Use Paste Questions (text mode).',
      });
      return;
    }

    if (body.mode !== undefined && body.mode !== 'text') {
      res.status(400).json({ error: 'Invalid extraction mode.' });
      return;
    }

    const repo = createFirestoreQuestionStore();
    const result = await extractQuestionsFromTextService(
      {
        text: typeof body.text === 'string' ? body.text : '',
        skipAiFallback: Boolean(body.skipAiFallback),
        sequentialRenumber: Boolean(body.sequentialRenumber),
      },
      repo
    );

    if (!result.ok) {
      res.status(result.statusCode).json({ error: result.error });
      return;
    }

    res.status(200).json({
      items: result.items,
      duplicateCount: result.duplicateCount,
      provider: result.provider,
      pageReports: [],
      rawText: result.rawText,
    });
  } catch {
    res.status(500).json({ error: 'Question extraction failed.' });
  }
}
