/**
 * Cryptographic and session protocol constants shared across offline CLI tools,
 * Vercel serverless handlers, and the browser Web Crypto client.
 */

export const SESSION_TTL_HOURS = 42;
export const SESSION_TTL_SECONDS = SESSION_TTL_HOURS * 60 * 60; // 151,200 seconds
export const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;

export const MANIFEST_FORMAT_VERSION = 1;
export const BANK_CIPHER_ALGORITHM = 'AES-256-GCM' as const;
export const AES_KEY_BITS = 256;
export const AES_KEY_BYTES = 32;
export const GCM_IV_BYTES = 12;
export const GCM_TAG_BYTES = 16;

export const ECDH_CURVE = 'P-256' as const;
export const HKDF_HASH = 'SHA-256' as const;
export const HKDF_INFO_PREFIX = 'vaultbank-ecdh-keywrap-v1';

/**
 * Binds manifest metadata into the AES-256-GCM Additional Authenticated Data (AAD)
 * so an attacker cannot swap a manifest or version label onto different ciphertext.
 */
export function buildBankAad(
  bankVersion: string,
  plaintextSha256: string,
  formatVersion: number = MANIFEST_FORMAT_VERSION,
): string {
  return `vaultbank:v${formatVersion}|bank:${bankVersion}|sha256:${plaintextSha256}|alg:${BANK_CIPHER_ALGORITHM}`;
}

/**
 * Binds session identity and target bank version into the ephemeral key-wrapping AAD.
 */
export function buildWrapAad(sessionId: string, userId: string, bankVersion: string): string {
  return `wrap:v1|sid:${sessionId}|uid:${userId}|bank:${bankVersion}`;
}

/**
 * Binds session, user, bank version, and both ephemeral public keys into HKDF info.
 */
export function buildHkdfInfo(
  sessionId: string,
  userId: string,
  bankVersion: string,
  clientPubFingerprint: string,
  serverPubFingerprint: string,
): string {
  return `${HKDF_INFO_PREFIX}|sid:${sessionId}|uid:${userId}|bank:${bankVersion}|cpk:${clientPubFingerprint}|spk:${serverPubFingerprint}`;
}
