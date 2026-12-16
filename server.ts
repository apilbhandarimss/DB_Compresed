import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import accessRequestHandler from './api/access/request.ts';
import adminRevokeHandler from './api/admin/revoke.ts';
import authCallbackHandler from './api/_routes/auth/callback.ts';
import authLogoutHandler from './api/_routes/auth/logout.ts';
import authStatusHandler from './api/_routes/auth/status.ts';
import authUrlHandler from './api/_routes/auth/url.ts';
import bankAddHandler from './api/_routes/bank/add.ts';
import bankDeleteHandler from './api/_routes/bank/delete.ts';
import bankMutateHandler from './api/_routes/bank/mutate.ts';
import bankQuestionsHandler from './api/_routes/bank/questions.ts';
import bankUpdateHandler from './api/_routes/bank/update.ts';
import githubBlobChunkHandler from './api/_routes/github/blob-chunk.ts';
import githubBranchHandler from './api/_routes/github/branch.ts';
import githubCommitHandler from './api/_routes/github/commit.ts';
import githubFileHandler from './api/_routes/github/file.ts';
import githubReposHandler from './api/_routes/github/repos.ts';
import githubTreeHandler from './api/_routes/github/tree.ts';
import keyAuthorizeHandler from './api/key/authorize.ts';
import pipelineConfigHandler from './api/pipeline/config.ts';
import sessionRenewHandler from './api/_routes/session/renew.ts';
import sessionValidateHandler from './api/_routes/session/validate.ts';
import setupStatusHandler from './api/setup/status.ts';
import { registerLocalDemoBankAdapter } from './api/_lib/bankApi.ts';
import { getMasterKeyForBankVersion, setLocalPreviewDemoMasterKey } from './api/_lib/keywrap.ts';
import type { ApiRequest, ApiResponse } from './api/_lib/http.ts';
import { SAMPLE_QUESTION_BANK_PAYLOAD } from './src/shared/sample-bank-data.ts';
import { encryptBankBuffer } from './tools/encrypt-bank.ts';

dotenv.config();

const PORT = Number(process.env['PORT'] || 3000);

function adaptHandler(
  handler: (req: ApiRequest, res: ApiResponse) => Promise<void>,
): (req: Request, res: Response) => Promise<void> {
  return async (req: Request, res: Response) => {
    try {
      await handler(req as unknown as ApiRequest, res as unknown as ApiResponse);
    } catch (err) {
      console.error('Unhandled API error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'INTERNAL_SERVER_ERROR', message: 'Unexpected server error.' });
      }
    }
  };
}

async function startServer(): Promise<void> {
  const app = express();
  const httpServer = http.createServer(app);
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16mb' }));

  // Prepare an in-memory encrypted demo bank for local preview when no external GitHub repo is configured
  const demoVersion = '2026.12.15-preview';
  let masterKey = getMasterKeyForBankVersion(demoVersion);
  if (!masterKey) {
    masterKey = crypto.randomBytes(32);
    setLocalPreviewDemoMasterKey(masterKey);
  }
  const initialDemo = encryptBankBuffer({
    plaintextJson: Buffer.from(JSON.stringify(SAMPLE_QUESTION_BANK_PAYLOAD), 'utf8'),
    masterKey,
    bankVersion: demoVersion,
    compression: 'gzip',
  });
  masterKey.fill(0);

  let currentDemoCiphertext = initialDemo.ciphertextWithTag;
  let currentDemoManifest = initialDemo.manifest;
  registerLocalDemoBankAdapter({
    get: () => ({ manifest: currentDemoManifest, ciphertextWithTag: currentDemoCiphertext }),
    set: (nextManifest, nextCiphertext) => {
      currentDemoManifest = nextManifest;
      currentDemoCiphertext = nextCiphertext;
    },
  });

  // Local preview simulator mimicking GitHub static raw distribution (NOT deployed on Vercel)
  app.get('/demo-bank/manifest.json', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.setHeader('ETag', `"${currentDemoManifest.ciphertextSha256}"`);
    res.json(currentDemoManifest);
  });

  app.get('/demo-bank/bank.enc', (_req, res) => {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(currentDemoCiphertext.byteLength));
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('ETag', `"${currentDemoManifest.ciphertextSha256}"`);
    res.send(currentDemoCiphertext);
  });

  // Mount the exact Vercel serverless handlers under /api/* and /auth/callback
  app.all('/api/auth/url', adaptHandler(authUrlHandler));
  app.all(['/auth/callback', '/auth/callback/', '/api/auth/callback'], adaptHandler(authCallbackHandler));
  app.all('/api/auth/status', adaptHandler(authStatusHandler));
  app.all('/api/auth/logout', adaptHandler(authLogoutHandler));

  app.all('/api/github/repos', adaptHandler(githubReposHandler));
  app.all('/api/github/tree', adaptHandler(githubTreeHandler));
  app.all('/api/github/file', adaptHandler(githubFileHandler));
  app.all('/api/github/branch', adaptHandler(githubBranchHandler));
  app.all('/api/github/blob-chunk', adaptHandler(githubBlobChunkHandler));
  app.all('/api/github/commit', adaptHandler(githubCommitHandler));

  app.all('/api/bank/questions', adaptHandler(bankQuestionsHandler));
  app.all('/api/bank/add', adaptHandler(bankAddHandler));
  app.all('/api/bank/update', adaptHandler(bankUpdateHandler));
  app.all('/api/bank/delete', adaptHandler(bankDeleteHandler));
  app.all('/api/bank/mutate', adaptHandler(bankMutateHandler));

  app.all('/api/access/request', adaptHandler(accessRequestHandler));
  app.all('/api/key/authorize', adaptHandler(keyAuthorizeHandler));
  app.all('/api/session/validate', adaptHandler(sessionValidateHandler));
  app.all('/api/session/renew', adaptHandler(sessionRenewHandler));
  app.all('/api/admin/revoke', adaptHandler(adminRevokeHandler));
  app.all('/api/setup/status', adaptHandler(setupStatusHandler));
  app.all('/api/pipeline/config', adaptHandler(pipelineConfigHandler));

  // Mount Vite middleware in development
  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`VaultBank server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
