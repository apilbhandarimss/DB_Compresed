import crypto from 'node:crypto';
import {
  AES_KEY_BYTES,
  ECDH_CURVE,
  GCM_IV_BYTES,
  HKDF_HASH,
  buildHkdfInfo,
  buildWrapAad,
} from '../../src/shared/crypto-constants.ts';

const subtle = crypto.webcrypto.subtle;

// In-memory runtime key ONLY for local non-Vercel dev demo simulation when BANK_MASTER_KEY_B64 is unset
let localPreviewDemoKey: Buffer | null = null;

export function setLocalPreviewDemoMasterKey(keyBuf: Buffer): void {
  if (keyBuf.length !== AES_KEY_BYTES) {
    throw new Error('Demo key must be 32 bytes.');
  }
  localPreviewDemoKey = Buffer.from(keyBuf);
}

export function isMasterKeyConfigured(): boolean {
  if (process.env.BANK_KEYRING_JSON?.trim()) return true;
  if (process.env.BANK_MASTER_KEY_B64?.trim()) return true;
  return Boolean(localPreviewDemoKey);
}

export function getMasterKeyForBankVersion(bankVersion: string): Buffer | null {
  const keyringRaw = process.env.BANK_KEYRING_JSON?.trim();
  if (keyringRaw) {
    try {
      const keyring = JSON.parse(keyringRaw) as Record<string, string>;
      const versionedB64 = keyring[bankVersion] || keyring.default;
      if (versionedB64) {
        const buf = Buffer.from(versionedB64.trim(), 'base64');
        if (buf.length === AES_KEY_BYTES) return buf;
      }
    } catch {
      return null;
    }
  }

  const singleB64 = process.env.BANK_MASTER_KEY_B64?.trim();
  if (singleB64) {
    const buf = Buffer.from(singleB64, 'base64');
    if (buf.length === AES_KEY_BYTES) return buf;
  }

  if (localPreviewDemoKey && process.env.VERCEL !== '1') {
    return Buffer.from(localPreviewDemoKey);
  }

  return null;
}

function jwkThumbprint(jwk: JsonWebKey): string {
  const canonical = JSON.stringify({
    crv: jwk.crv,
    kty: jwk.kty,
    x: jwk.x,
    y: jwk.y,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('base64url');
}

export interface WrapKeyParams {
  masterKey: Buffer;
  clientPublicKeyJwk: JsonWebKey;
  sessionId: string;
  userId: string;
  bankVersion: string;
}

export interface WrapKeyResult {
  serverPublicKeyJwk: JsonWebKey;
  saltB64: string;
  wrapIvB64: string;
  wrappedKeyB64: string;
  wrapAad: string;
  hkdfInfo: string;
}

/**
 * Performs ephemeral ECDH (P-256) + HKDF-SHA-256 + AES-256-GCM key wrapping.
 * The master key is wrapped under a fresh single-use session KEK and never transmitted in plaintext.
 */
export async function wrapMasterKeyEphemeral(params: WrapKeyParams): Promise<WrapKeyResult> {
  const { masterKey, clientPublicKeyJwk, sessionId, userId, bankVersion } = params;

  if (masterKey.length !== AES_KEY_BYTES) {
    throw new Error('Invalid master key length.');
  }

  // Strictly reject private key material or non-P-256 public keys
  if (
    !clientPublicKeyJwk ||
    clientPublicKeyJwk.kty !== 'EC' ||
    clientPublicKeyJwk.crv !== ECDH_CURVE ||
    typeof clientPublicKeyJwk.x !== 'string' ||
    typeof clientPublicKeyJwk.y !== 'string' ||
    'd' in clientPublicKeyJwk
  ) {
    throw new Error('INVALID_CLIENT_PUBLIC_KEY');
  }

  const sanitizedClientJwk: JsonWebKey = {
    kty: 'EC',
    crv: ECDH_CURVE,
    x: clientPublicKeyJwk.x,
    y: clientPublicKeyJwk.y,
    ext: true,
  };

  const clientPubKey = await subtle.importKey(
    'jwk',
    sanitizedClientJwk,
    { name: 'ECDH', namedCurve: ECDH_CURVE },
    true,
    [],
  );

  const serverKeyPair = await subtle.generateKey(
    { name: 'ECDH', namedCurve: ECDH_CURVE },
    true,
    ['deriveBits'],
  );

  const serverPublicKeyJwk = await subtle.exportKey('jwk', serverKeyPair.publicKey);
  const sharedBits = await subtle.deriveBits(
    { name: 'ECDH', public: clientPubKey },
    serverKeyPair.privateKey,
    256,
  );

  const salt = crypto.randomBytes(16);
  const wrapIv = crypto.randomBytes(GCM_IV_BYTES);
  const hkdfInfo = buildHkdfInfo(
    sessionId,
    userId,
    bankVersion,
    jwkThumbprint(sanitizedClientJwk),
    jwkThumbprint(serverPublicKeyJwk),
  );
  const wrapAad = buildWrapAad(sessionId, userId, bankVersion);

  const hkdfBaseKey = await subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const kek = await subtle.deriveKey(
    {
      name: 'HKDF',
      hash: HKDF_HASH,
      salt,
      info: Buffer.from(hkdfInfo, 'utf8'),
    },
    hkdfBaseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );

  const wrappedBuffer = await subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: wrapIv,
      additionalData: Buffer.from(wrapAad, 'utf8'),
    },
    kek,
    masterKey,
  );

  // Zero sensitive copy
  masterKey.fill(0);

  return {
    serverPublicKeyJwk: {
      kty: serverPublicKeyJwk.kty,
      crv: serverPublicKeyJwk.crv,
      x: serverPublicKeyJwk.x,
      y: serverPublicKeyJwk.y,
    },
    saltB64: salt.toString('base64'),
    wrapIvB64: wrapIv.toString('base64'),
    wrappedKeyB64: Buffer.from(wrappedBuffer).toString('base64'),
    wrapAad,
    hkdfInfo,
  };
}
