import crypto from 'node:crypto';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import accessRequestHandler from './api/access/request.ts';
import adminRevokeHandler from './api/admin/revoke.ts';
import keyAuthorizeHandler from './api/key/authorize.ts';
import pipelineConfigHandler from './api/pipeline/config.ts';
import sessionRenewHandler from './api/session/renew.ts';
import sessionValidateHandler from './api/session/validate.ts';
import setupStatusHandler from './api/setup/status.ts';
import { getMasterKeyForBankVersion, setLocalPreviewDemoMasterKey } from './api/_lib/keywrap.ts';
import type { ApiRequest, ApiResponse } from './api/_lib/http.ts';
import { SAMPLE_QUESTION_BANK_PAYLOAD } from './src/shared/sample-bank-data.ts';
import { encryptBankBuffer } from './tools/encrypt-bank.ts';

dotenv.config();

const PORT = 3000;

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
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '64kb' }));

  // Prepare an in-memory encrypted demo bank for local preview when no external GitHub repo is configured
  const demoVersion = '2026.12.15-preview';
  let masterKey = getMasterKeyForBankVersion(demoVersion);
  if (!masterKey) {
    masterKey = crypto.randomBytes(32);
    setLocalPreviewDemoMasterKey(masterKey);
  }
  const { ciphertextWithTag, manifest } = encryptBankBuffer({
    plaintextJson: Buffer.from(JSON.stringify(SAMPLE_QUESTION_BANK_PAYLOAD), 'utf8'),
    masterKey,
    bankVersion: demoVersion,
    compression: 'gzip',
  });
  masterKey.fill(0);

  // Local preview simulator mimicking GitHub static raw distribution (NOT deployed on Vercel)
  app.get('/demo-bank/manifest.json', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.setHeader('ETag', `"${manifest.ciphertextSha256}"`);
    res.json(manifest);
  });

  app.get('/demo-bank/bank.enc', (_req, res) => {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(ciphertextWithTag.byteLength));
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('ETag', `"${manifest.ciphertextSha256}"`);
    res.send(ciphertextWithTag);
  });

  // Mount the exact Vercel serverless handlers under /api/*
  app.all('/api/access/request', adaptHandler(accessRequestHandler));
  app.all('/api/key/authorize', adaptHandler(keyAuthorizeHandler));
  app.all('/api/session/validate', adaptHandler(sessionValidateHandler));
  app.all('/api/session/renew', adaptHandler(sessionRenewHandler));
  app.all('/api/admin/revoke', adaptHandler(adminRevokeHandler));
  app.all('/api/setup/status', adaptHandler(setupStatusHandler));
  app.all('/api/pipeline/config', adaptHandler(pipelineConfigHandler));

  // Mount Vite middleware in development
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static('dist'));
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`VaultBank preview server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
