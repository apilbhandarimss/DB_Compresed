# VaultBank

**An encrypted database and question-bank workstation powered by GitHub.**

VaultBank lets you store, access, query, and manage large datasets without relying on a traditional database server. It uses GitHub as a storage and distribution layer, AES-256-GCM for encryption, and browser-side processing to handle everything from decryption to indexing and SQL queries.

A database containing 70,000+ records can be compressed, encrypted, distributed as a small collection of files, and queried directly in the browser.

The idea is simple: **your data lives in your repository, while the browser handles the actual database operations.**

## What it does

### Encrypted storage and distribution

VaultBank stores databases as encrypted `.enc` files alongside a `manifest.json` file containing metadata and integrity information.

You can load a database directly from:
- GitHub raw file URLs
- jsDelivr CDN mirrors
- Connected GitHub repositories
- Local file uploads

Once loaded, the browser verifies the file's SHA-256 checksum, decrypts it in memory, and makes it available for querying. Successfully loaded data can also be cached in IndexedDB for subsequent access.

### SQL console

VaultBank includes a SQL console that works with both encrypted and ordinary data files.

You can open `.enc`, `.json`, and `.csv` files, inspect their contents, and query them using SQL. Encrypted files can be unlocked directly inside the console using a master key.

Supported operations include:

- `SHOW TABLES`, `DESCRIBE`
- `SELECT`, `GROUP BY`
- `INSERT`, `UPDATE`, `DELETE`
- `CREATE TABLE`, `ALTER TABLE`, `DROP TABLE`

Queries can run against individual files or across loaded tables.

Changes to encrypted databases go through a re-encryption process with round-trip verification before they can be downloaded or pushed to GitHub.

### Automatic data inspection

Not every JSON file follows the same structure. VaultBank attempts to recognize different data layouts automatically, including:

- Flat arrays of objects
- Wrapped collections
- Grouped records
- Nested maps
- Individual JSON objects

Recognized data is presented in an editable table.

When the data looks like a question bank, VaultBank also enables dedicated question views, including question cards and tables, with LaTeX rendering and sanitized SVG previews.

### Temporary key access

For deployments that require controlled access, VaultBank supports an optional session-based key authorization system.

The process uses:

- Ephemeral ECDH over P-256
- HKDF-SHA-256 for key derivation
- AES-256-GCM for key wrapping
- HMAC-SHA-256 signed session tokens

An authorized session can receive the wrapped master key, which is imported into the browser as a non-extractable Web Crypto key.

Sessions expire after 42 hours by default. The server can also revoke sessions and clients.

### GitHub workspace

VaultBank isn't limited to reading databases. It also includes a GitHub workspace for managing the underlying files.

After connecting your GitHub account, you can:

- Browse repositories and branches.
- Open and edit JSON, CSV, and SQL files.
- Stage changes across multiple files.
- Create atomic multi-file commits.
- Extract legacy `.env` and `.enc` archives.
- Manage encrypted master-key profiles in a private GitHub repository.

This makes GitHub both the storage layer and the version-control system for your database.

### Client SDK and API

VaultBank also provides a standalone TypeScript client:

`src/sdk/vaultbankClient.ts`

External applications can use the SDK and REST API to access or modify databases without having to implement the entire encryption and data-handling pipeline themselves.

The API includes authentication, access control, database operations, and session management. It is designed to work with Vercel deployments.

---

## Project structure

```text
api/
  _lib/            Authentication, encryption and GitHub helpers
  _routes/         API route handlers
  access/          Session token issuance
  admin/           Session and client revocation
  key/             Ephemeral key authorization
  pipeline/        Pipeline configuration endpoint
  setup/           Deployment status endpoint

dist-bank/         Sample encrypted database and manifest

docs/              Deployment and security documentation

src/
  components/      Application UI components
  lib/             Crypto, SQL, codecs, caching and GitHub
  sdk/             Standalone client SDK
  shared/          Shared types and constants
  workers/         Background decryption, indexing and search

tools/             Key generation, encryption and verification CLI

tests/             Pipeline, SQL, codec and Git DB tests

server.ts          Express + Vite development server
```

## Getting started

### Requirements

- Node.js 20 or later
- npm

### Run locally

Clone the repository and install its dependencies:

```bash
npm install
```

Create a local environment file:

```bash
cp .env.example .env
```

Configure whichever environment variables your setup requires.

Start the development server:

```bash
npm run dev
```

The Express and Vite development server runs on port `3000`.

### Build and type checking

```bash
npm run build
npm run lint
```

---

## CLI utilities

VaultBank includes command-line tools for preparing and verifying encrypted databases without using the browser.

### Generate keys and secrets

Generate a 256-bit master key:

```bash
npm run key:generate -- --key-file ./.secrets/master.key
```

Generate fresh session-signing and admin secrets:

```bash
npm run key:generate -- --print-secrets
```

Create a scrypt hash for an access passphrase:

```bash
npm run key:generate -- --hash-passphrase --id cohort-2026
```

### Encrypt a database

You can encrypt a JSON database offline and produce the corresponding manifest:

```bash
npm run encrypt:bank -- \
  --input /path/to/bank.json \
  --out-dir ./dist-bank \
  --version 2026.12.15 \
  --compress gzip \
  --key-file ./.secrets/master.key
```

### Verify an encrypted database

Verify the generated bundle before distributing it:

```bash
npm run verify:bank -- \
  --enc ./dist-bank/bank.enc \
  --manifest ./dist-bank/manifest.json \
  --key-file ./.secrets/master.key
```

---

## Testing

The project includes automated tests for the encryption pipeline, SQL engine, database codecs, and GitHub workspace.

Run the pipeline tests:

```bash
npm run test:pipeline
```

Run the Git DB tests:

```bash
npx tsx --test tests/gitdb.test.ts
```

---

## Configuration

VaultBank uses environment variables to configure encryption, authentication, storage, and deployment.

| Variable | Description |
|---|---|
| `BANK_MASTER_KEY_B64` | Base64-encoded 32-byte AES-256-GCM master key. |
| `BANK_KEYRING_JSON` | Optional mapping of database versions to encryption keys. |
| `SESSION_SIGNING_SECRET` | Secret used to sign session tokens with HMAC-SHA-256. |
| `ACCESS_PASSPHRASE_HASHES` | JSON array containing salted scrypt passphrase records. |
| `VAULT_PASSPHRASE` | Optional passphrase for local development or simpler deployments. |
| `ADMIN_API_SECRET` | Bearer secret required for administrative revocation. |
| `GITHUB_BANK_URL` | Default GitHub raw or jsDelivr database URL. |
| `GITHUB_DATABASES_JSON` | Optional configuration for multiple database sources. |
| `VITE_GITHUB_BANK_BASE_URL` | Client-side default database source. |
| `GITHUB_CLIENT_ID` | GitHub OAuth application client ID. |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth application client secret. |
| `GITHUB_WRITE_TOKEN` | Optional server-side token for GitHub write operations. |
| `ALLOWED_ORIGINS` | Origins permitted to access cross-origin API endpoints. |
| `KV_REST_API_URL` | Upstash or Vercel KV endpoint for persistent session state. |
| `KV_REST_API_TOKEN` | Authentication token for the KV service. |
| `APP_URL` | Public URL of the deployed application. |

Not every variable is required. The exact configuration depends on whether you're running VaultBank locally, using public encrypted files, or deploying the full authorization and GitHub integration stack.

For deployment instructions, key rotation, and SDK integration examples, see:

`docs/DEPLOYMENT_AND_SECURITY.md`

---

## Design philosophy

VaultBank takes a different approach to database distribution.

Instead of requiring every dataset to live behind a dedicated database server, it uses GitHub for file storage and distribution while moving decryption, indexing, caching, and querying into the browser.

This makes it possible to distribute relatively large databases using ordinary files while retaining encryption and version control.

It isn't intended to replace PostgreSQL or other server-side database systems. It's built for a different use case: **portable, encrypted datasets that can be distributed, accessed, and managed without maintaining a traditional database infrastructure.**
