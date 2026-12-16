# VaultBank

Encrypted database and question-bank workstation backed by GitHub storage, AES-256-GCM encryption, client-side Web Worker indexing, IndexedDB caching, and an in-browser SQL console.

## Overview

VaultBank stores large structured datasets (such as compressed 70,000+ record JSON payloads) as encrypted `.enc` files paired with a `manifest.json` integrity descriptor. Files are fetched directly from GitHub (`raw.githubusercontent.com` or `cdn.jsdelivr.net`), connected repositories via GitHub OAuth, or local uploads, and decrypted strictly inside browser memory.

Key capabilities:

- **Direct GitHub Distribution & IndexedDB Cache**: Streams `bank.enc` and `manifest.json` from GitHub or CDN mirrors, verifies SHA-256 checksums and GCM AAD tags, and commits atomically to browser IndexedDB.
- **SQL Console on Encrypted and Plaintext Files**: Select any `.enc`, `.json`, or `.csv` target file (or query across all loaded tables). Locked `.enc` files can be decrypted inline with a master key, queried/mutated with SQL (`SHOW TABLES`, `DESCRIBE`, `SELECT`, `GROUP BY`, `INSERT`, `UPDATE`, `DELETE`, `CREATE TABLE`, `ALTER TABLE`, `DROP TABLE`), and re-encrypted with round-trip verification before downloading, staging, or pushing to GitHub.
- **Auto-Detected Data Table & Question Bank Views**: Inspects arbitrary JSON shapes (flat arrays, wrapped collections, grouped maps, nested maps, single objects) into editable tabular grids and activates Question Card / Question Table views with LaTeX rendering and sanitized SVG preview when question fields are detected.
- **42-Hour Ephemeral ECDH Key Wrapping**: Optional server-signed sessions (`POST /api/access/request`, `POST /api/key/authorize`) wrap the 256-bit master key via ephemeral ECDH P-256 + HKDF-SHA-256 + AES-256-GCM into a non-extractable Web Crypto key in browser memory.
- **Git Database Workspace & Account Keychain**: Connect GitHub OAuth to browse branches, edit JSON/CSV/SQL files, stage atomic multi-file commits, extract legacy `.env` + `.enc` archives, and store encrypted master key profiles in a private GitHub repository.
- **Client SDK & REST Pipeline**: Drop-in browser client (`src/sdk/vaultbankClient.ts`) and Vercel-compatible `/api/*` endpoints so external web apps can query or mutate encrypted GitHub databases.

---

## Project Structure

```text
api/
  _lib/            Auth, ECDH key wrapping, GitHub Git Data API helpers, session store
  _routes/         Auth, bank CRUD, GitHub tree/commit, and session lifecycle handlers
  access/          POST /api/access/request (42h session token issuance)
  admin/           POST /api/admin/revoke (session and client revocation)
  key/             POST /api/key/authorize (ephemeral ECDH key wrap)
  pipeline/        GET /api/pipeline/config
  setup/           GET /api/setup/status
dist-bank/         Sample encrypted bank.enc and manifest.json
docs/              Deployment and security architecture notes
src/
  components/      UI panels (GitDatabaseWorkspace, SqlConsoleView, EncryptedEncEditor, HostedBankEncPanel, etc.)
  lib/             AES-256-GCM browser crypto, SQL engine, dataset codecs, IndexedDB cache, GitHub client
  sdk/             Standalone client SDK (vaultbankClient.ts)
  shared/          Shared types, crypto constants, schema normalizer
  workers/         Web Worker for background decryption, search, and indexing
tools/             CLI utilities to generate keys, encrypt JSON banks, and verify .enc bundles
tests/             Automated pipeline, SQL, codec, and Git DB test suites
server.ts          Express + Vite dev server with local /demo-bank simulation
```

---

## Requirements

- Node.js 20+
- npm

---

## Local Development

1. Install dependencies:

```bash
npm install
```

2. Create a local `.env` file from `.env.example` and configure the variables you need (see Environment Variables below).

3. Start the development server (runs Express + Vite on port `3000`):

```bash
npm run dev
```

4. Build for production or check TypeScript types:

```bash
npm run build
npm run lint
```

---

## CLI Tools

Generate keys, secrets, and passphrase hashes:

```bash
# Generate a 256-bit master key into a file
npm run key:generate -- --key-file ./.secrets/master.key

# Print fresh SESSION_SIGNING_SECRET and ADMIN_API_SECRET values
npm run key:generate -- --print-secrets

# Hash an access passphrase with scrypt
npm run key:generate -- --hash-passphrase --id cohort-2026
```

Encrypt a JSON file offline and verify the resulting bundle:

```bash
npm run encrypt:bank -- \
  --input /path/to/bank.json \
  --out-dir ./dist-bank \
  --version 2026.12.15 \
  --compress gzip \
  --key-file ./.secrets/master.key

npm run verify:bank -- \
  --enc ./dist-bank/bank.enc \
  --manifest ./dist-bank/manifest.json \
  --key-file ./.secrets/master.key
```

---

## Testing

Run the pipeline security tests and the Git DB / SQL / codec test suite:

```bash
npm run test:pipeline
npx tsx --test tests/gitdb.test.ts
```

---

## Environment Variables

Configure these in `.env` locally or in your hosting provider's environment settings (`.env.example` lists the full set):

| Variable | Purpose |
| :--- | :--- |
| `BANK_MASTER_KEY_B64` | Base64-encoded 32-byte AES-256-GCM master key kept on the server |
| `BANK_KEYRING_JSON` | Optional JSON map of `bankVersion` to base64 key for key rotation |
| `SESSION_SIGNING_SECRET` | Secret used to HMAC-SHA-256 sign 42-hour session tokens |
| `ACCESS_PASSPHRASE_HASHES` | JSON array of salted `scrypt` passphrase records |
| `VAULT_PASSPHRASE` | Optional fallback passphrase for local development or single-passphrase setups |
| `ADMIN_API_SECRET` | Bearer secret required by `POST /api/admin/revoke` |
| `GITHUB_BANK_URL` | Default raw GitHub or jsDelivr base URL for `manifest.json` and `bank.enc` |
| `GITHUB_DATABASES_JSON` | Optional JSON map of named database URLs |
| `VITE_GITHUB_BANK_BASE_URL` | Client-side default source URL (`/` relative or HTTPS URL) |
| `GITHUB_CLIENT_ID` | GitHub OAuth app client ID for repository read/write access |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth app client secret |
| `GITHUB_WRITE_TOKEN` | Optional server token for `/api/bank/*` write endpoints |
| `ALLOWED_ORIGINS` | Comma-separated origins allowed for cross-origin SDK/API calls |
| `KV_REST_API_URL` | Upstash / Vercel KV REST endpoint for durable revocation and replay protection |
| `KV_REST_API_TOKEN` | Upstash / Vercel KV REST token |
| `APP_URL` | Public base URL of the deployed application |

See `docs/DEPLOYMENT_AND_SECURITY.md` for full deployment steps, key rotation instructions, and SDK integration examples.
