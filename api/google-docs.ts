import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  readJsonBody,
  requireAuthenticatedRequest,
  setNoStoreHeaders,
} from './_lib/auth.js';
import { isFirebaseAdminConfigured } from './_lib/firebaseAdmin.js';
import {
  createFirestoreGoogleDocsStore,
  importSyncGoogleDocService,
  listGoogleDocSourcesService,
  listGoogleSyncLogsService,
  parsePreviewGoogleDocService,
  unlinkGoogleDocSourceService,
  type ImportSyncPayload,
  type ParsePreviewInput,
} from './_lib/googleDocsStore.js';

/**
 * Consolidated Google Docs Integration Serverless Function (1 Vercel Function for all 5 routes).
 * Keeps total Vercel Serverless Functions at 11 (within Hobby plan's 12-function limit).
 *
 * Mapped via `vercel.json` rewrite:
 *   /api/google-docs/(.*) -> /api/google-docs?route=$1
 *
 * Routes:
 *   GET    /api/google-docs/sources
 *   GET    /api/google-docs/logs
 *   POST   /api/google-docs/parse-preview
 *   POST   /api/google-docs/import-sync
 *   DELETE /api/google-docs/sources/:id
 */

function resolveSubRoute(req: VercelRequest): string {
  const queryRoute = req.query?.route;
  if (typeof queryRoute === 'string' && queryRoute.trim()) {
    return queryRoute.replace(/^\/+|\/+$/g, '');
  }
  if (Array.isArray(queryRoute) && queryRoute.length > 0) {
    return queryRoute
      .map((s) => String(s))
      .join('/')
      .replace(/^\/+|\/+$/g, '');
  }

  const rawUrl = String(req.url ?? '');
  const pathname = rawUrl.split('?')[0] ?? '';
  const match = pathname.match(/^\/api\/google-docs\/(.+?)\/?$/);
  return match ? match[1] : '';
}

function readGoogleAccessTokenHeader(req: VercelRequest): string | null {
  const raw = req.headers['x-google-access-token'];
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (Array.isArray(raw) && raw[0]?.trim()) return raw[0].trim();
  return null;
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  setNoStoreHeaders(res);

  const method = String(req.method ?? 'GET').toUpperCase();
  const subRoute = resolveSubRoute(req);

  if (
    subRoute !== 'sources' &&
    subRoute !== 'logs' &&
    subRoute !== 'parse-preview' &&
    subRoute !== 'import-sync' &&
    !subRoute.startsWith('sources/')
  ) {
    res.status(404).json({ error: 'Google Docs API endpoint not found.' });
    return;
  }

  // Enforce strict per-route HTTP methods before doing any work
  if (subRoute === 'sources' && method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }
  if (subRoute === 'logs' && method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }
  if ((subRoute === 'parse-preview' || subRoute === 'import-sync') && method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }
  if (subRoute.startsWith('sources/') && method !== 'DELETE') {
    res.setHeader('Allow', 'DELETE');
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
    // Protect ALL Google Docs endpoints with server-side session + revocation + CSRF checks
    const auth = await requireAuthenticatedRequest(req, res);
    if (!auth) return;

    const repo = createFirestoreGoogleDocsStore();

    if (subRoute === 'sources') {
      const sources = await listGoogleDocSourcesService(repo);
      res.status(200).json(sources);
      return;
    }

    if (subRoute === 'logs') {
      const logs = await listGoogleSyncLogsService(repo);
      res.status(200).json(logs);
      return;
    }

    if (subRoute === 'parse-preview') {
      const payload = readJsonBody(req) as ParsePreviewInput;
      const googleToken = readGoogleAccessTokenHeader(req);
      const result = await parsePreviewGoogleDocService(payload, googleToken, repo);
      if (!result.ok) {
        res.status(result.statusCode).json({ error: result.error });
        return;
      }
      res.status(200).json(result.data);
      return;
    }

    if (subRoute === 'import-sync') {
      const payload = readJsonBody(req) as ImportSyncPayload;
      const result = await importSyncGoogleDocService(payload, repo);
      if (!result.ok) {
        res.status(result.statusCode).json({ error: result.error });
        return;
      }
      res.status(200).json(result.data);
      return;
    }

    if (subRoute.startsWith('sources/')) {
      const encodedId = subRoute.slice('sources/'.length);
      let sourceId = '';
      try {
        sourceId = decodeURIComponent(encodedId);
      } catch {
        res.status(400).json({ error: 'Invalid Google Doc source ID.' });
        return;
      }

      const result = await unlinkGoogleDocSourceService(sourceId, repo);
      if (!result.ok) {
        res.status(result.statusCode).json({ error: result.error });
        return;
      }
      res.status(200).json({ ok: true });
      return;
    }

    res.status(404).json({ error: 'Google Docs API endpoint not found.' });
  } catch {
    res.status(500).json({ error: 'Google Docs request failed. Please try again.' });
  }
}
