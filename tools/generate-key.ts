import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const args: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      args[key] = next;
      i += 1;
    } else {
      args[key] = true;
    }
  }
  return args;
}

export function hashPassphraseScrypt(passphrase: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

async function readSecretFromStdin(promptText: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => {
    rl.question(promptText, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args['hash-passphrase']) {
    const fromEnv = process.env.VAULT_PASSPHRASE?.trim();
    const passphrase = fromEnv || (await readSecretFromStdin('Enter passphrase to hash: '));
    if (passphrase.length < 8) {
      console.error('Error: passphrase must be at least 8 characters.');
      process.exit(1);
    }
    const id = typeof args.id === 'string' && args.id.trim() ? args.id.trim() : 'default';
    const hash = hashPassphraseScrypt(passphrase);
    const entry = JSON.stringify([{ id, hash }]);
    console.log('\nAdd this JSON array to Vercel Env -> ACCESS_PASSPHRASE_HASHES:\n');
    console.log(entry);
    return;
  }

  const masterKey = crypto.randomBytes(32).toString('base64');

  if (typeof args['key-file'] === 'string') {
    const targetPath = path.resolve(process.cwd(), args['key-file']);
    if (fs.existsSync(targetPath) && !args.force) {
      console.error(`Refusing to overwrite existing key file: ${targetPath} (pass --force to overwrite)`);
      process.exit(1);
    }
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, `${masterKey}\n`, { mode: 0o600 });
    fs.chmodSync(targetPath, 0o600);
    console.log(`Generated 256-bit master key at ${targetPath} (mode 0600). Key bytes were not printed.`);
  }

  if (args['print-secrets']) {
    const sessionSecret = crypto.randomBytes(32).toString('base64');
    const adminSecret = crypto.randomBytes(32).toString('base64');
    console.log('# Paste these into Vercel Environment Variables (Server-only, never commit):');
    if (typeof args['key-file'] !== 'string') {
      console.log(`BANK_MASTER_KEY_B64=${masterKey}`);
    }
    console.log(`SESSION_SIGNING_SECRET=${sessionSecret}`);
    console.log(`ADMIN_API_SECRET=${adminSecret}`);
  } else if (typeof args['key-file'] !== 'string') {
    console.log(
      'Usage:\n' +
        '  npm run key:generate -- --key-file ./.secrets/master.key\n' +
        '  npm run key:generate -- --print-secrets\n' +
        '  npm run key:generate -- --hash-passphrase --id cohort-2026\n',
    );
  }
}

const isCli = process.argv[1]?.endsWith('generate-key.ts');
if (isCli) {
  main().catch((err) => {
    console.error('Key generation failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
