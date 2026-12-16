/**
 * Domain models, encrypted manifest format, and API contracts.
 * QuestionRecord preserves arbitrary fields produced by the Python pipeline.
 */

export type DifficultyLevel = 'easy' | 'medium' | 'hard' | string;

export interface QuestionOption {
  id?: string;
  label?: string;
  text: string;
}

export interface QuestionRecord {
  id: string | number;
  exam?: string;
  question: string;
  options: Array<string | QuestionOption>;
  answer?: string | number | string[];
  solution?: string;
  subject: string;
  chapter: string;
  chapter_no?: string;
  difficulty?: DifficultyLevel;
  language?: string;
  image?: string;
  svg?: string;
  /** Preserves any additional fields produced by the Python processing pipeline */
  [key: string]: unknown;
}

export type BankCompression = 'none' | 'gzip';

export interface BankManifest {
  formatVersion: number;
  bankVersion: string;
  algorithm: 'AES-256-GCM';
  compression: BankCompression;
  ivB64: string;
  aad: string;
  plaintextSha256: string;
  ciphertextSha256: string;
  plaintextBytes: number;
  ciphertextBytes: number;
  questionCount: number;
  releasedAt: string;
  encryptedFileName?: string;
}

export interface AccessRequestBody {
  userId?: string;
  passphrase?: string;
  mode?: 'passphrase' | 'server-auto';
}

export interface SessionInfo {
  sessionId: string;
  userId: string;
  issuedAt: number;
  expiresAt: number;
  serverTime: number;
  ttlSeconds: number;
}

export interface AccessRequestResponse {
  sessionToken: string;
  session: SessionInfo;
}

export interface KeyAuthorizeRequestBody {
  bankVersion: string;
  clientPublicKeyJwk: JsonWebKey;
}

export interface KeyAuthorizeResponse {
  bankVersion: string;
  serverPublicKeyJwk: JsonWebKey;
  saltB64: string;
  wrapIvB64: string;
  wrappedKeyB64: string;
  wrapAad: string;
  hkdfInfo: string;
  session: SessionInfo;
}

export interface SessionValidateResponse {
  valid: boolean;
  session: SessionInfo;
}

export interface SessionRenewResponse {
  sessionToken: string;
  session: SessionInfo;
}

export interface AdminRevokeRequestBody {
  sessionId?: string;
  userId?: string;
  revokeBefore?: number;
  reason?: string;
}

export interface AdminRevokeResponse {
  ok: boolean;
  revokedAt: number;
  target: {
    sessionId?: string;
    userId?: string;
    revokeBefore?: number;
  };
}

export interface SetupStatusResponse {
  passphraseConfigured: boolean;
  masterKeyConfigured: boolean;
  autoUnlockAvailable: boolean;
  requiresFirstRunSetup: boolean;
  storageMode: 'kv' | 'memory';
  defaultSourceUrl: string;
}

export interface SetupClaimBody {
  passphrase: string;
  label?: string;
}

export type CachePhase =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'verifying'
  | 'cached'
  | 'decrypting'
  | 'unlocked'
  | 'error';

export interface CacheStats {
  hasCachedBank: boolean;
  cachedVersion: string | null;
  remoteVersion: string | null;
  updateAvailable: boolean;
  ciphertextBytes: number;
  questionCount: number | null;
  downloadedAt: number | null;
  integrityVerified: boolean;
  persistentStorageGranted: boolean | null;
  sourceUrl: string;
}
