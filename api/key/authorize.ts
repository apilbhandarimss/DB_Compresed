import { authenticateSessionRequest } from '../_lib/auth.ts';
import {
  applySecurityHeadersAndCors,
  getClientIp,
  parseJsonBody,
  sendError,
  type ApiRequest,
  type ApiResponse,
} from '../_lib/http.ts';
import { getMasterKeyForBankVersion, wrapMasterKeyEphemeral } from '../_lib/keywrap.ts';
import { sessionStore } from '../_lib/store.ts';
import type { KeyAuthorizeRequestBody, KeyAuthorizeResponse } from '../../src/shared/types.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!applySecurityHeadersAndCors(req, res)) return;
  if (req.method !== 'POST') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST is supported.');
    return;
  }

  const clientIp = getClientIp(req);
  const ipLimit = await sessionStore.checkRateLimit(`keyauth:ip:${clientIp}`, 30, 15 * 60 * 1000);
  if (!ipLimit.allowed) {
    sendError(res, 429, 'RATE_LIMITED', 'Too many key authorization requests.');
    return;
  }

  const auth = await authenticateSessionRequest(req);
  if (!auth.ok) {
    sendError(res, auth.status, auth.error, auth.message);
    return;
  }

  let body: KeyAuthorizeRequestBody;
  try {
    body = await parseJsonBody<KeyAuthorizeRequestBody>(req);
  } catch {
    sendError(res, 400, 'INVALID_BODY', 'Request body must be valid JSON.');
    return;
  }

  const bankVersion = typeof body.bankVersion === 'string' ? body.bankVersion.trim() : '';
  if (!bankVersion || bankVersion.length > 64) {
    sendError(res, 400, 'INVALID_BANK_VERSION', 'bankVersion is required.');
    return;
  }

  const masterKey = getMasterKeyForBankVersion(bankVersion);
  if (!masterKey) {
    sendError(
      res,
      503,
      'MASTER_KEY_NOT_CONFIGURED',
      `No master key is configured on the server for bank version "${bankVersion}".`,
    );
    return;
  }

  try {
    const wrapped = await wrapMasterKeyEphemeral({
      masterKey,
      clientPublicKeyJwk: body.clientPublicKeyJwk,
      sessionId: auth.payload.sessionId,
      userId: auth.payload.userId,
      bankVersion,
    });

    const response: KeyAuthorizeResponse = {
      bankVersion,
      serverPublicKeyJwk: wrapped.serverPublicKeyJwk,
      saltB64: wrapped.saltB64,
      wrapIvB64: wrapped.wrapIvB64,
      wrappedKeyB64: wrapped.wrappedKeyB64,
      wrapAad: wrapped.wrapAad,
      hkdfInfo: wrapped.hkdfInfo,
      session: auth.info,
    };
    res.status(200).json(response);
  } catch (err) {
    masterKey.fill(0);
    const msg = err instanceof Error ? err.message : 'Key wrapping failed.';
    if (msg === 'INVALID_CLIENT_PUBLIC_KEY') {
      sendError(res, 400, 'INVALID_CLIENT_PUBLIC_KEY', 'Client public key must be a valid ECDH P-256 public JWK.');
      return;
    }
    sendError(res, 500, 'KEY_WRAP_FAILED', 'Unable to wrap decryption key.');
  }
}
