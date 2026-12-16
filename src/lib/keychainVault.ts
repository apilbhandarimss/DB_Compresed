import { AES_KEY_BITS, GCM_IV_BYTES } from '../shared/crypto-constants.ts';
import { base64ToUint8Array } from './legacyBankExtractor.ts';

export interface SavedVaultDbProfile {
  id: string;
  label: string;
  sourceType: 'url' | 'github';
  sourceUrl?: string;
  repoOwner?: string;
  repoName?: string;
  branch?: string;
  manifestPath?: string;
  encPath?: string;
  masterKeyB64: string;
  keyring?: Record<string, string>;
  updatedAt: string;
}

export interface EncryptedKeystoreEnvelope {
  formatVersion: 1;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  cipher: 'AES-256-GCM';
  saltB64: string;
  ivB64: string;
  aad: string;
  ciphertextB64: string;
  updatedAt: string;
  profileCount: number;
}

export const KEYSTORE_REPO_FILE_PATH = '.vaultbank/keystore.enc.json';
export const DEFAULT_KEYSTORE_REPO_NAME = 'vaultbank-keystore';
const KEYSTORE_AAD = 'vaultbank-keystore:v1';
const PBKDF2_ITERATIONS = 250_000;

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function derivePassphraseKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
  usage: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  const passBytes = new TextEncoder().encode(passphrase);
  const baseKey = await crypto.subtle.importKey('raw', passBytes, 'PBKDF2', false, ['deriveKey']);
  try {
    return await crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        hash: 'SHA-256',
        salt,
        iterations,
      },
      baseKey,
      { name: 'AES-GCM', length: AES_KEY_BITS },
      false,
      [usage],
    );
  } finally {
    passBytes.fill(0);
  }
}

export async function sealKeystoreProfiles(
  profiles: SavedVaultDbProfile[],
  passphrase: string,
): Promise<EncryptedKeystoreEnvelope> {
  const cleanPass = passphrase.trim();
  if (cleanPass.length < 8) {
    throw new Error('Keychain passphrase must be at least 8 characters.');
  }

  const salt = new Uint8Array(new ArrayBuffer(16));
  const iv = new Uint8Array(new ArrayBuffer(GCM_IV_BYTES));
  crypto.getRandomValues(salt);
  crypto.getRandomValues(iv);

  const key = await derivePassphraseKey(cleanPass, salt, PBKDF2_ITERATIONS, 'encrypt');
  const payloadBytes = new TextEncoder().encode(JSON.stringify({ profiles }));
  const encryptedAb = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: new TextEncoder().encode(KEYSTORE_AAD),
    },
    key,
    payloadBytes,
  );
  payloadBytes.fill(0);

  return {
    formatVersion: 1,
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    cipher: 'AES-256-GCM',
    saltB64: bytesToBase64(salt),
    ivB64: bytesToBase64(iv),
    aad: KEYSTORE_AAD,
    ciphertextB64: bytesToBase64(new Uint8Array(encryptedAb)),
    updatedAt: new Date().toISOString(),
    profileCount: profiles.length,
  };
}

export async function unsealKeystoreProfiles(
  envelope: EncryptedKeystoreEnvelope,
  passphrase: string,
): Promise<SavedVaultDbProfile[]> {
  if (
    !envelope ||
    envelope.formatVersion !== 1 ||
    envelope.kdf !== 'PBKDF2-SHA256' ||
    envelope.cipher !== 'AES-256-GCM' ||
    !envelope.saltB64 ||
    !envelope.ivB64 ||
    !envelope.ciphertextB64
  ) {
    throw new Error('Invalid encrypted keystore format.');
  }
  if (envelope.aad !== KEYSTORE_AAD) {
    throw new Error('Keystore AAD metadata mismatch.');
  }

  const salt = base64ToUint8Array(envelope.saltB64);
  const iv = base64ToUint8Array(envelope.ivB64);
  const cipherBytes = base64ToUint8Array(envelope.ciphertextB64);
  const iterations = Math.max(100_000, Number(envelope.iterations) || PBKDF2_ITERATIONS);

  const key = await derivePassphraseKey(passphrase.trim(), salt, iterations, 'decrypt');
  let plainAb: ArrayBuffer;
  try {
    plainAb = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: new TextEncoder().encode(envelope.aad),
      },
      key,
      cipherBytes.buffer,
    );
  } catch {
    throw new Error('Incorrect keychain passphrase or corrupted keystore.');
  }

  const parsed = JSON.parse(new TextDecoder().decode(plainAb)) as {
    profiles?: SavedVaultDbProfile[];
  };
  return Array.isArray(parsed.profiles) ? parsed.profiles : [];
}
