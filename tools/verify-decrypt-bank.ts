import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  AES_KEY_BYTES,
  BANK_CIPHER_ALGORITHM,
  GCM_IV_BYTES,
  GCM_TAG_BYTES,
  buildBankAad,
} from '../src/shared/crypto-constants.ts';
import type { BankManifest, QuestionRecord } from '../src/shared/types.ts';
import { loadMasterKeyFromEnvOrFile } from './encrypt-bank.ts';

export interface VerifyDecryptResult {
  plaintextJson: Buffer;
  questions: QuestionRecord[];
  manifest: BankManifest;
}

/**
 * Verifies ciphertext SHA-256, AES-256-GCM tag + AAD, decompresses if needed,
 * verifies plaintext SHA-256, and validates the question-bank array schema.
 */
export function decryptAndVerifyBankBuffer(
  ciphertextWithTag: Buffer,
  manifest: BankManifest,
  masterKey: Buffer,
): VerifyDecryptResult {
  if (masterKey.length !== AES_KEY_BYTES) {
    throw new Error(`Invalid key length: expected ${AES_KEY_BYTES} bytes.`);
  }
  if (manifest.algorithm !== BANK_CIPHER_ALGORITHM) {
    throw new Error(`Unsupported cipher algorithm: ${manifest.algorithm}`);
  }
  if (ciphertextWithTag.byteLength !== manifest.ciphertextBytes) {
    throw new Error(
      `Ciphertext byte size mismatch: expected ${manifest.ciphertextBytes}, got ${ciphertextWithTag.byteLength}`,
    );
  }
  if (ciphertextWithTag.byteLength <= GCM_TAG_BYTES) {
    throw new Error('Ciphertext buffer is too short to contain a valid GCM tag.');
  }

  const actualCipherSha = crypto.createHash('sha256').update(ciphertextWithTag).digest('hex');
  if (actualCipherSha !== manifest.ciphertextSha256) {
    throw new Error(`Ciphertext SHA-256 mismatch: expected ${manifest.ciphertextSha256}, got ${actualCipherSha}`);
  }

  const expectedAad = buildBankAad(
    manifest.bankVersion,
    manifest.plaintextSha256,
    manifest.formatVersion,
  );
  if (manifest.aad !== expectedAad) {
    throw new Error('Manifest AAD does not match expected metadata binding.');
  }

  const iv = Buffer.from(manifest.ivB64, 'base64');
  if (iv.length !== GCM_IV_BYTES) {
    throw new Error(`Invalid IV length: expected ${GCM_IV_BYTES} bytes, got ${iv.length}`);
  }

  const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.byteLength - GCM_TAG_BYTES);
  const authTag = ciphertextWithTag.subarray(ciphertextWithTag.byteLength - GCM_TAG_BYTES);

  const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, iv);
  decipher.setAAD(Buffer.from(manifest.aad, 'utf8'));
  decipher.setAuthTag(authTag);

  const decryptedPayload = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const plaintextJson =
    manifest.compression === 'gzip' ? zlib.gunzipSync(decryptedPayload) : decryptedPayload;

  const actualPlainSha = crypto.createHash('sha256').update(plaintextJson).digest('hex');
  if (actualPlainSha !== manifest.plaintextSha256) {
    throw new Error(`Plaintext SHA-256 mismatch: expected ${manifest.plaintextSha256}, got ${actualPlainSha}`);
  }

  const parsed = JSON.parse(plaintextJson.toString('utf8')) as
    | QuestionRecord[]
    | { questions: QuestionRecord[] };

  const questions = Array.isArray(parsed) ? parsed : parsed.questions;
  if (!Array.isArray(questions)) {
    throw new Error('Decrypted JSON does not contain a valid question array.');
  }
  if (questions.length !== manifest.questionCount) {
    throw new Error(
      `Question count mismatch: manifest states ${manifest.questionCount}, found ${questions.length}`,
    );
  }

  return { plaintextJson, questions, manifest };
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
  const encPath = args.enc;
  const manifestPath = args.manifest;

  if (!encPath || !manifestPath) {
    console.error(
      'Usage: npm run verify:bank -- --enc <bank.enc> --manifest <manifest.json> [--out <verified.json>] [--key-file <path>]',
    );
    process.exit(1);
  }

  const resolvedEnc = path.resolve(process.cwd(), encPath);
  const resolvedManifest = path.resolve(process.cwd(), manifestPath);

  const manifest = JSON.parse(fs.readFileSync(resolvedManifest, 'utf8')) as BankManifest;
  const ciphertextWithTag = fs.readFileSync(resolvedEnc);
  const masterKey = loadMasterKeyFromEnvOrFile(args['key-file']);

  try {
    const result = decryptAndVerifyBankBuffer(ciphertextWithTag, manifest, masterKey);

    // Self-verify that tampering with 1 byte of ciphertext fails GCM authentication
    const tampered = Buffer.from(ciphertextWithTag);
    tampered[0] ^= 0xff;
    let tamperRejected = false;
    try {
      decryptAndVerifyBankBuffer(tampered, manifest, masterKey);
    } catch {
      tamperRejected = true;
    }
    if (!tamperRejected) {
      throw new Error('CRITICAL: Tampered ciphertext was NOT rejected.');
    }

    if (args.out) {
      const resolvedOut = path.resolve(process.cwd(), args.out);
      fs.writeFileSync(resolvedOut, result.plaintextJson);
    }

    console.log(
      JSON.stringify(
        {
          verified: true,
          bankVersion: result.manifest.bankVersion,
          questionCount: result.questions.length,
          tamperCheckPassed: tamperRejected,
          sampleSubjects: [...new Set(result.questions.slice(0, 200).map((q) => q.subject))].slice(0, 8),
        },
        null,
        2,
      ),
    );
  } finally {
    masterKey.fill(0);
  }
}

const isCli = process.argv[1]?.endsWith('verify-decrypt-bank.ts');
if (isCli) {
  try {
    runCli();
  } catch (err) {
    console.error('Verification failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
