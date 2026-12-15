import {
  AES_KEY_BITS,
  ECDH_CURVE,
  HKDF_HASH,
} from '../shared/crypto-constants.ts';
import type { KeyAuthorizeResponse, SessionInfo } from '../shared/types.ts';

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const inputBytes =
    data instanceof Uint8Array
      ? new Uint8Array(data)
      : new Uint8Array(data);
  const digest = await crypto.subtle.digest('SHA-256', inputBytes.buffer);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export interface EphemeralEcdhClient {
  privateKey: CryptoKey;
  publicKeyJwk: JsonWebKey;
}

/**
 * Generates a fresh, non-extractable in-memory ECDH P-256 keypair.
 * The private key can never be exported from Web Crypto.
 */
export async function generateEphemeralEcdh(): Promise<EphemeralEcdhClient> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: ECDH_CURVE },
    false,
    ['deriveBits'],
  );
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return {
    privateKey: pair.privateKey,
    publicKeyJwk: {
      kty: jwk.kty,
      crv: jwk.crv,
      x: jwk.x,
      y: jwk.y,
    },
  };
}

/**
 * Derives the shared ECDH + HKDF KEK and unwraps the server-provided AES-256-GCM bank key
 * directly into a non-extractable CryptoKey held strictly in JS memory.
 */
export async function unwrapBankDecryptionKey(
  clientPrivateKey: CryptoKey,
  authResponse: KeyAuthorizeResponse,
): Promise<CryptoKey> {
  const serverPubKey = await crypto.subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: ECDH_CURVE,
      x: authResponse.serverPublicKeyJwk.x,
      y: authResponse.serverPublicKeyJwk.y,
      ext: true,
    },
    { name: 'ECDH', namedCurve: ECDH_CURVE },
    false,
    [],
  );

  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: serverPubKey },
    clientPrivateKey,
    256,
  );

  const hkdfBase = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const encoder = new TextEncoder();

  const kek = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: HKDF_HASH,
      salt: base64ToBytes(authResponse.saltB64),
      info: encoder.encode(authResponse.hkdfInfo),
    },
    hkdfBase,
    { name: 'AES-GCM', length: AES_KEY_BITS },
    false,
    ['unwrapKey'],
  );

  return crypto.subtle.unwrapKey(
    'raw',
    base64ToBytes(authResponse.wrappedKeyB64),
    kek,
    {
      name: 'AES-GCM',
      iv: base64ToBytes(authResponse.wrapIvB64),
      additionalData: encoder.encode(authResponse.wrapAad),
    },
    { name: 'AES-GCM', length: AES_KEY_BITS },
    false, // Non-extractable: client JS cannot export the raw master key
    ['decrypt'],
  );
}

/**
 * Computes remaining seconds using the server-provided reference timestamp rather than
 * trusting the browser's wall clock as authority.
 */
export function computeServerSyncedRemainingSeconds(
  session: SessionInfo,
  syncedAtClientMs: number,
): number {
  const elapsedSinceSync = Math.max(0, Date.now() - syncedAtClientMs);
  const estimatedServerNow = session.serverTime + elapsedSinceSync;
  return Math.max(0, Math.floor((session.expiresAt - estimatedServerNow) / 1000));
}
