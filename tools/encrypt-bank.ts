import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  AES_KEY_BYTES,
  BANK_CIPHER_ALGORITHM,
  GCM_IV_BYTES,
  MANIFEST_FORMAT_VERSION,
  buildBankAad,
} from '../src/shared/crypto-constants.ts';
import type { BankCompression, BankManifest } from '../src/shared/types.ts';

export interface EncryptBankOptions {
  plaintextJson: Buffer;
  masterKey: Buffer;
  bankVersion: string;
  compression?: BankCompression;
  questionCount?: number;
  encryptedFileName?: string;
}

export interface EncryptBankResult {
  ciphertextWithTag: Buffer;
  manifest: BankManifest;
}

/**
 * Encrypts a JSON question-bank Buffer using AES-256-GCM in exact Web Crypto API layout:
 * ciphertext || 16-byte GCM authentication tag.
 */
export function encryptBankBuffer(options: EncryptBankOptions): EncryptBankResult {
  const {
    plaintextJson,
    masterKey,
    bankVersion,
    compression = 'gzip',
    encryptedFileName = 'bank.enc',
  } = options;

  if (masterKey.length !== AES_KEY_BYTES) {
    throw new Error(`Master key must be exactly ${AES_KEY_BYTES} bytes (256 bits).`);
  }
  if (!bankVersion.trim()) {
    throw new Error('bankVersion must be a non-empty string.');
  }

  let parsedCount = options.questionCount;
  if (parsedCount === undefined) {
    const parsed = JSON.parse(plaintextJson.toString('utf8')) as unknown;
    if (Array.isArray(parsed)) {
      parsedCount = parsed.length;
    } else if (
      parsed &&
      typeof parsed === 'object' &&
      Array.isArray((parsed as { questions?: unknown[] }).questions)
    ) {
      parsedCount = (parsed as { questions: unknown[] }).questions.length;
    } else {
      throw new Error('Input JSON must be an array of questions or { questions: [...] }.');
    }
  }

  const plaintextSha256 = crypto.createHash('sha256').update(plaintextJson).digest('hex');
  const payloadToEncrypt = compression === 'gzip' ? zlib.gzipSync(plaintextJson, { level: 9 }) : plaintextJson;

  const iv = crypto.randomBytes(GCM_IV_BYTES);
  const aad = buildBankAad(bankVersion, plaintextSha256, MANIFEST_FORMAT_VERSION);

  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));

  const encrypted = Buffer.concat([cipher.update(payloadToEncrypt), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const ciphertextWithTag = Buffer.concat([encrypted, authTag]);

  const ciphertextSha256 = crypto.createHash('sha256').update(ciphertextWithTag).digest('hex');

  const manifest: BankManifest = {
    formatVersion: MANIFEST_FORMAT_VERSION,
    bankVersion,
    algorithm: BANK_CIPHER_ALGORITHM,
    compression,
    ivB64: iv.toString('base64'),
    aad,
    plaintextSha256,
    ciphertextSha256,
    plaintextBytes: plaintextJson.byteLength,
    ciphertextBytes: ciphertextWithTag.byteLength,
    questionCount: parsedCount,
    releasedAt: new Date().toISOString(),
    encryptedFileName,
  };

  return { ciphertextWithTag, manifest };
}

export function loadMasterKeyFromEnvOrFile(keyFilePath?: string): Buffer {
  let rawB64: string | undefined;

  if (keyFilePath) {
    const resolved = path.resolve(process.cwd(), keyFilePath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Key file not found: ${resolved}`);
    }
    rawB64 = fs.readFileSync(resolved, 'utf8').trim();
  } else if (process.env.BANK_MASTER_KEY_B64) {
    rawB64 = process.env.BANK_MASTER_KEY_B64.trim();
  }

  if (!rawB64) {
    throw new Error('Missing master key. Set BANK_MASTER_KEY_B64 env var or pass --key-file <path>.');
  }

  const keyBuf = Buffer.from(rawB64, 'base64');
  if (keyBuf.length !== AES_KEY_BYTES) {
    throw new Error(`Decoded master key must be ${AES_KEY_BYTES} bytes, got ${keyBuf.length}.`);
  }
  return keyBuf;
}

function parseCliArgs(argv: string[]): Record<string, string> {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const val = argv[i + 1];
    if (val && !val.startsWith('--')) {
      args[key] = val;
      i += 1;
    }
  }
  return args;
}

function runCli(): void {
  const args = parseCliArgs(process.argv.slice(2));
  const inputPath = args.input;
  const outDir = args['out-dir'] || './dist-bank';
  const bankVersion = args.version || new Date().toISOString().slice(0, 10);
  const compression = (args.compress === 'none' ? 'none' : 'gzip') as BankCompression;

  if (!inputPath) {
    console.error(
      'Usage: npm run encrypt:bank -- --input <path/to/bank.json> [--out-dir ./dist-bank] [--version 2026.12.15] [--compress gzip|none] [--key-file <path>]',
    );
    process.exit(1);
  }

  const resolvedInput = path.resolve(process.cwd(), inputPath);
  const resolvedOutDir = path.resolve(process.cwd(), outDir);
  const outEncPath = path.resolve(resolvedOutDir, 'bank.enc');
  const outManifestPath = path.resolve(resolvedOutDir, 'manifest.json');

  if (!fs.existsSync(resolvedInput)) {
    console.error(`Input file does not exist: ${resolvedInput}`);
    process.exit(1);
  }
  if (outEncPath === resolvedInput || outManifestPath === resolvedInput) {
    console.error('Refusing to overwrite input bank.json.');
    process.exit(1);
  }

  const masterKey = loadMasterKeyFromEnvOrFile(args['key-file']);
  const plaintextJson = fs.readFileSync(resolvedInput);

  const { ciphertextWithTag, manifest } = encryptBankBuffer({
    plaintextJson,
    masterKey,
    bankVersion,
    compression,
  });

  // Zero sensitive key buffer once encryption finishes
  masterKey.fill(0);

  fs.mkdirSync(resolvedOutDir, { recursive: true });
  fs.writeFileSync(outEncPath, ciphertextWithTag);
  fs.writeFileSync(outManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  console.log(
    JSON.stringify(
      {
        status: 'encrypted',
        bankVersion: manifest.bankVersion,
        compression: manifest.compression,
        questionCount: manifest.questionCount,
        plaintextBytes: manifest.plaintextBytes,
        ciphertextBytes: manifest.ciphertextBytes,
        ciphertextSha256: manifest.ciphertextSha256,
        outputs: [outEncPath, outManifestPath],
      },
      null,
      2,
    ),
  );
}

const isCli = process.argv[1]?.endsWith('encrypt-bank.ts');
if (isCli) {
  try {
    runCli();
  } catch (err) {
    console.error('Encryption failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
