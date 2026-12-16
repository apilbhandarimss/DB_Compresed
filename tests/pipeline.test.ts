import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import zlib from 'node:zlib';
import accessRequestHandler from '../api/access/request.ts';
import adminRevokeHandler from '../api/admin/revoke.ts';
import bankQuestionsHandler from '../api/_routes/bank/questions.ts';
import keyAuthorizeHandler from '../api/key/authorize.ts';
import pipelineConfigHandler from '../api/pipeline/config.ts';
import setupStatusHandler from '../api/setup/status.ts';
import sessionRenewHandler from '../api/_routes/session/renew.ts';
import sessionValidateHandler from '../api/_routes/session/validate.ts';
import {
  authenticateSessionRequest,
  hashScryptSecret,
  issueNewSession,
} from '../api/_lib/auth.ts';
import type { ApiRequest, ApiResponse } from '../api/_lib/http.ts';
import { sessionStore } from '../api/_lib/store.ts';
import { normalizeBankPayload } from '../src/shared/bankNormalizer.ts';
import {
  AES_KEY_BITS,
  ECDH_CURVE,
  HKDF_HASH,
  SESSION_TTL_MS,
} from '../src/shared/crypto-constants.ts';
import { SAMPLE_QUESTION_BANK_PAYLOAD } from '../src/shared/sample-bank-data.ts';
import type { KeyAuthorizeResponse } from '../src/shared/types.ts';
import { encryptBankBuffer } from '../tools/encrypt-bank.ts';
import { decryptAndVerifyBankBuffer } from '../tools/verify-decrypt-bank.ts';

const subtle = crypto.webcrypto.subtle;

function mockApiCall(
  method: string,
  headers: Record<string, string> = {},
  body?: unknown,
): {
  req: ApiRequest;
  res: ApiResponse;
  result: () => { statusCode: number; jsonBody: unknown };
} {
  let statusCode = 200;
  let jsonBody: unknown = undefined;
  const responseHeaders: Record<string, string> = {};

  const req: ApiRequest = {
    method,
    headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
    body,
    socket: { remoteAddress: '127.0.0.1' },
  };

  const res: ApiResponse = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(data: unknown) {
      jsonBody = data;
    },
    setHeader(name: string, value: string | string[]) {
      responseHeaders[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
    },
    end() {},
  };

  return { req, res, result: () => ({ statusCode, jsonBody }) };
}

test('AES-256-GCM encryption & verification round-trip preserves exact nested question schema (gzip and uncompressed)', () => {
  const masterKey = crypto.randomBytes(32);
  const plaintextJson = Buffer.from(JSON.stringify(SAMPLE_QUESTION_BANK_PAYLOAD), 'utf8');
  const expectedNormalized = normalizeBankPayload(SAMPLE_QUESTION_BANK_PAYLOAD);

  for (const compression of ['gzip', 'none'] as const) {
    const { ciphertextWithTag, manifest } = encryptBankBuffer({
      plaintextJson,
      masterKey,
      bankVersion: '2026.12.15-test',
      compression,
    });

    assert.equal(manifest.algorithm, 'AES-256-GCM');
    assert.equal(manifest.questionCount, expectedNormalized.length);

    const verified = decryptAndVerifyBankBuffer(ciphertextWithTag, manifest, masterKey);
    assert.deepEqual(verified.rawPayload, SAMPLE_QUESTION_BANK_PAYLOAD);
    assert.equal(verified.questions[0].exam, 'ioe');
    assert.equal(verified.questions[0].subject, 'mathematics');
    assert.equal(verified.questions[0].chapter_no, '1.1');
    assert.equal(verified.questions[0].id, '59227ad00581');
  }
});

test('Corrupted ciphertext, altered auth tag, and tampered manifest AAD are strictly rejected', () => {
  const masterKey = crypto.randomBytes(32);
  const plaintextJson = Buffer.from(JSON.stringify(SAMPLE_QUESTION_BANK_PAYLOAD), 'utf8');
  const { ciphertextWithTag, manifest } = encryptBankBuffer({
    plaintextJson,
    masterKey,
    bankVersion: '2026.12.15-tamper',
    compression: 'gzip',
  });

  // 1. Corrupt ciphertext byte
  const badCipher = Buffer.from(ciphertextWithTag);
  badCipher[0] ^= 0xff;
  assert.throws(() => decryptAndVerifyBankBuffer(badCipher, manifest, masterKey));

  // 2. Corrupt GCM tag byte (last 16 bytes)
  const badTag = Buffer.from(ciphertextWithTag);
  badTag[badTag.length - 1] ^= 0x01;
  assert.throws(() => decryptAndVerifyBankBuffer(badTag, manifest, masterKey));

  // 3. Tamper manifest version / AAD
  const badManifest = { ...manifest, bankVersion: '2099.01.01' };
  assert.throws(() => decryptAndVerifyBankBuffer(ciphertextWithTag, badManifest, masterKey));
});

test('Ephemeral ECDH + HKDF key-wrapping delivers non-extractable Web Crypto key that decrypts cached bank', async () => {
  sessionStore.resetMemoryForTests();
  const masterKey = crypto.randomBytes(32);
  const passphrase = 'correct-horse-battery-staple';

  process.env.BANK_MASTER_KEY_B64 = masterKey.toString('base64');
  process.env.SESSION_SIGNING_SECRET = crypto.randomBytes(32).toString('base64');
  process.env.ACCESS_PASSPHRASE_HASHES = JSON.stringify([
    { id: 'test-cohort', hash: hashScryptSecret(passphrase) },
  ]);

  const plaintextJson = Buffer.from(JSON.stringify(SAMPLE_QUESTION_BANK_PAYLOAD), 'utf8');
  const { ciphertextWithTag, manifest } = encryptBankBuffer({
    plaintextJson,
    masterKey,
    bankVersion: '2026.12.15-ecdh',
    compression: 'gzip',
  });

  // 1. Request access session
  const accessCall = mockApiCall('POST', {}, { userId: 'learner-42', passphrase });
  await accessRequestHandler(accessCall.req, accessCall.res);
  const accessRes = accessCall.result();
  assert.equal(accessRes.statusCode, 200);
  const { sessionToken, session } = accessRes.jsonBody as {
    sessionToken: string;
    session: { expiresAt: number; issuedAt: number; sessionId: string };
  };
  assert.equal(session.expiresAt - session.issuedAt, SESSION_TTL_MS);

  // 2. Client generates non-extractable ephemeral ECDH P-256 keypair
  const clientPair = await subtle.generateKey(
    { name: 'ECDH', namedCurve: ECDH_CURVE },
    false,
    ['deriveBits'],
  );
  const clientPubJwk = await subtle.exportKey('jwk', clientPair.publicKey);

  // 3. Request wrapped key from server
  const keyCall = mockApiCall(
    'POST',
    { authorization: `Bearer ${sessionToken}` },
    { bankVersion: manifest.bankVersion, clientPublicKeyJwk: clientPubJwk },
  );
  await keyAuthorizeHandler(keyCall.req, keyCall.res);
  const keyRes = keyCall.result();
  assert.equal(keyRes.statusCode, 200);
  const wrappedPayload = keyRes.jsonBody as KeyAuthorizeResponse;

  // 4. Browser unwraps key as non-extractable CryptoKey
  const serverPubKey = await subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: ECDH_CURVE,
      x: wrappedPayload.serverPublicKeyJwk.x,
      y: wrappedPayload.serverPublicKeyJwk.y,
      ext: true,
    },
    { name: 'ECDH', namedCurve: ECDH_CURVE },
    false,
    [],
  );
  const sharedBits = await subtle.deriveBits(
    { name: 'ECDH', public: serverPubKey },
    clientPair.privateKey,
    256,
  );
  const hkdfBase = await subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const kek = await subtle.deriveKey(
    {
      name: 'HKDF',
      hash: HKDF_HASH,
      salt: Buffer.from(wrappedPayload.saltB64, 'base64'),
      info: Buffer.from(wrappedPayload.hkdfInfo, 'utf8'),
    },
    hkdfBase,
    { name: 'AES-GCM', length: AES_KEY_BITS },
    false,
    ['unwrapKey'],
  );

  const unwrappedBankKey = await subtle.unwrapKey(
    'raw',
    Buffer.from(wrappedPayload.wrappedKeyB64, 'base64'),
    kek,
    {
      name: 'AES-GCM',
      iv: Buffer.from(wrappedPayload.wrapIvB64, 'base64'),
      additionalData: Buffer.from(wrappedPayload.wrapAad, 'utf8'),
    },
    { name: 'AES-GCM', length: AES_KEY_BITS },
    false,
    ['decrypt'],
  );

  assert.equal(unwrappedBankKey.extractable, false);

  // 5. Decrypt cached ciphertext using unwrapped key
  const decryptedBuf = await subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: Buffer.from(manifest.ivB64, 'base64'),
      additionalData: Buffer.from(manifest.aad, 'utf8'),
    },
    unwrappedBankKey,
    ciphertextWithTag,
  );
  const uncompressed = zlib.gunzipSync(Buffer.from(decryptedBuf));
  const decodedPayload = JSON.parse(uncompressed.toString('utf8'));
  assert.deepEqual(decodedPayload, SAMPLE_QUESTION_BANK_PAYLOAD);
});

test('42-hour server expiration, renewal rotation, and admin revocation are enforced', async () => {
  sessionStore.resetMemoryForTests();
  process.env.SESSION_SIGNING_SECRET = crypto.randomBytes(32).toString('base64');
  process.env.ADMIN_API_SECRET = 'super-secret-admin-token';

  const startMs = 1_760_000_000_000;
  const issued = issueNewSession('student-99', 'test-cohort', startMs);
  assert.equal(issued.payload.expiresAt - issued.payload.issuedAt, SESSION_TTL_MS);

  // Before 42 hours -> valid
  const beforeExpiry = await authenticateSessionRequest(
    { headers: { authorization: `Bearer ${issued.token}` } },
    startMs + SESSION_TTL_MS - 1000,
  );
  assert.equal(beforeExpiry.ok, true);

  // Exactly at 42 hours -> expired
  const atExpiry = await authenticateSessionRequest(
    { headers: { authorization: `Bearer ${issued.token}` } },
    startMs + SESSION_TTL_MS,
  );
  assert.equal(atExpiry.ok, false);
  if (!atExpiry.ok) {
    assert.equal(atExpiry.error, 'SESSION_EXPIRED');
  }

  // Test live session validate + renew + replay rejection + admin revocation
  const liveSession = issueNewSession('student-live', 'test-cohort', Date.now());

  const validateOk = mockApiCall('POST', { authorization: `Bearer ${liveSession.token}` });
  await sessionValidateHandler(validateOk.req, validateOk.res);
  assert.equal(validateOk.result().statusCode, 200);

  const renewOk = mockApiCall('POST', { authorization: `Bearer ${liveSession.token}` });
  await sessionRenewHandler(renewOk.req, renewOk.res);
  assert.equal(renewOk.result().statusCode, 200);
  const renewedToken = (renewOk.result().jsonBody as { sessionToken: string }).sessionToken;
  assert.notEqual(renewedToken, liveSession.token);

  // Replaying old token for renewal must be rejected
  const replayCall = mockApiCall('POST', { authorization: `Bearer ${liveSession.token}` });
  await sessionRenewHandler(replayCall.req, replayCall.res);
  assert.equal(replayCall.result().statusCode, 409);

  // Admin revokes session
  const revokeCall = mockApiCall(
    'POST',
    { authorization: 'Bearer super-secret-admin-token' },
    { sessionId: liveSession.payload.sessionId },
  );
  await adminRevokeHandler(revokeCall.req, revokeCall.res);
  assert.equal(revokeCall.result().statusCode, 200);

  // Renewed token sharing same sessionId is now revoked immediately
  const postRevokeValidate = mockApiCall('POST', { authorization: `Bearer ${renewedToken}` });
  await sessionValidateHandler(postRevokeValidate.req, postRevokeValidate.res);
  assert.equal(postRevokeValidate.result().statusCode, 403);
});

test('Pipeline config endpoint exposes GitHub database link without secrets and gzip reduces payload size', async () => {
  sessionStore.resetMemoryForTests();
  process.env.GITHUB_BANK_URL = 'https://cdn.jsdelivr.net/gh/example/bank@main';
  process.env.ALLOWED_ORIGINS = 'https://my-other-app.vercel.app';
  process.env.BANK_MASTER_KEY_B64 = crypto.randomBytes(32).toString('base64');

  const cfgCall = mockApiCall('GET', {
    origin: 'https://my-other-app.vercel.app',
    host: 'vault.vercel.app',
  });
  await pipelineConfigHandler(cfgCall.req, cfgCall.res);
  const cfgRes = cfgCall.result();
  assert.equal(cfgRes.statusCode, 200);

  const body = cfgRes.jsonBody as {
    defaultDatabaseUrl: string;
    protocol: { compression: string[]; keyConfigured: boolean };
    endpoints: Record<string, string>;
  };
  assert.equal(body.defaultDatabaseUrl, 'https://cdn.jsdelivr.net/gh/example/bank@main');
  assert.equal(body.protocol.keyConfigured, true);
  assert.ok(body.protocol.compression.includes('gzip'));
  assert.equal(JSON.stringify(body).includes(process.env.BANK_MASTER_KEY_B64), false);

  // Verify gzip compression significantly reduces ciphertext size on repetitive nested JSON
  const expandedPayload = {
    ioe: {
      mathematics: Array.from({ length: 20 }, (_, i) => ({
        ...SAMPLE_QUESTION_BANK_PAYLOAD.ioe.mathematics[0],
        id: `Q-${i}`,
      })),
    },
  };
  const expanded = Buffer.from(JSON.stringify(expandedPayload), 'utf8');
  const masterKey = Buffer.from(process.env.BANK_MASTER_KEY_B64, 'base64');
  const compressed = encryptBankBuffer({
    plaintextJson: expanded,
    masterKey,
    bankVersion: '2026.12.15-gz',
    compression: 'gzip',
  });
  assert.ok(compressed.manifest.ciphertextBytes < compressed.manifest.plaintextBytes * 0.5);
});

test('Automatic Question Bank server-key unlock works without passphrase and stays isolated from /api/bank/* REST endpoints', async () => {
  sessionStore.resetMemoryForTests();
  const prevPassHashes = process.env.ACCESS_PASSPHRASE_HASHES;
  const prevVaultPass = process.env.VAULT_PASSPHRASE;
  delete process.env.ACCESS_PASSPHRASE_HASHES;
  delete process.env.VAULT_PASSPHRASE;

  try {
    const masterKey = crypto.randomBytes(32);
    process.env.BANK_MASTER_KEY_B64 = masterKey.toString('base64');
    process.env.SESSION_SIGNING_SECRET = crypto.randomBytes(32).toString('base64');
    process.env.ADMIN_API_SECRET = 'auto-test-admin-secret';

    // 1. Setup status reports autoUnlockAvailable without requiring passphrase setup
    const statusCall = mockApiCall('GET');
    await setupStatusHandler(statusCall.req, statusCall.res);
    assert.equal(statusCall.result().statusCode, 200);
    const statusBody = statusCall.result().jsonBody as {
      masterKeyConfigured: boolean;
      autoUnlockAvailable: boolean;
      passphraseConfigured: boolean;
    };
    assert.equal(statusBody.masterKeyConfigured, true);
    assert.equal(statusBody.autoUnlockAvailable, true);
    assert.equal(statusBody.passphraseConfigured, false);
    assert.equal(JSON.stringify(statusBody).includes(process.env.BANK_MASTER_KEY_B64), false);

    // 2. Auto-session issued without passphrase
    const autoCall = mockApiCall('POST', {}, { mode: 'server-auto' });
    await accessRequestHandler(autoCall.req, autoCall.res);
    assert.equal(autoCall.result().statusCode, 200);
    const { sessionToken, session } = autoCall.result().jsonBody as {
      sessionToken: string;
      session: { userId: string; sessionId: string };
    };
    assert.equal(session.userId, 'question-bank');

    // 3. ECDH key wrap delivers decryption key cleanly without exposing raw master key
    const clientPair = await subtle.generateKey(
      { name: 'ECDH', namedCurve: ECDH_CURVE },
      false,
      ['deriveBits'],
    );
    const clientPubJwk = await subtle.exportKey('jwk', clientPair.publicKey);
    const keyCall = mockApiCall(
      'POST',
      { authorization: `Bearer ${sessionToken}` },
      { bankVersion: '2026.12.16-auto', clientPublicKeyJwk: clientPubJwk },
    );
    await keyAuthorizeHandler(keyCall.req, keyCall.res);
    assert.equal(keyCall.result().statusCode, 200);
    const keyBodyStr = JSON.stringify(keyCall.result().jsonBody);
    assert.equal(keyBodyStr.includes(process.env.BANK_MASTER_KEY_B64), false);

    // 4. Server-auto session cannot call passphrase-protected /api/bank/questions endpoint
    const bankApiCall = mockApiCall('GET', { authorization: `Bearer ${sessionToken}` });
    await bankQuestionsHandler(bankApiCall.req, bankApiCall.res);
    assert.equal(bankApiCall.result().statusCode, 403);
    assert.equal(
      (bankApiCall.result().jsonBody as { error?: string }).error,
      'PASSPHRASE_SESSION_REQUIRED',
    );

    // 5. Admin revocation still terminates server-auto sessions immediately
    const revokeCall = mockApiCall(
      'POST',
      { authorization: 'Bearer auto-test-admin-secret' },
      { sessionId: session.sessionId },
    );
    await adminRevokeHandler(revokeCall.req, revokeCall.res);
    assert.equal(revokeCall.result().statusCode, 200);

    const validateAfterRevoke = mockApiCall('POST', { authorization: `Bearer ${sessionToken}` });
    await sessionValidateHandler(validateAfterRevoke.req, validateAfterRevoke.res);
    assert.equal(validateAfterRevoke.result().statusCode, 403);
  } finally {
    if (prevPassHashes !== undefined) process.env.ACCESS_PASSPHRASE_HASHES = prevPassHashes;
    else delete process.env.ACCESS_PASSPHRASE_HASHES;
    if (prevVaultPass !== undefined) process.env.VAULT_PASSPHRASE = prevVaultPass;
    else delete process.env.VAULT_PASSPHRASE;
  }
});

