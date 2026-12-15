# VaultBank Encrypted Question-Bank Pipeline — Deployment & Security Guide

## Architecture Summary

1. **GitHub (Encrypted Data Distribution)**: Hosts `manifest.json` and `bank.enc` (AES-256-GCM encrypted, optionally gzip-compressed). The browser downloads directly from GitHub via HTTPS and caches in **IndexedDB** using atomic staging-to-active swaps. Vercel never proxies the 40 MB database.
2. **Vercel (Authentication, 42h Sessions & Key Wrapping)**: Stores the 256-bit master key (`BANK_MASTER_KEY_B64` / `BANK_KEYRING_JSON`) and `scrypt`-hashed passphrases exclusively in server environment variables. Issues 42-hour HMAC-SHA-256 signed sessions and wraps the master key per-session using **ephemeral ECDH P-256 + HKDF-SHA-256 + AES-256-GCM**.
3. **Browser (Web Crypto + Web Worker + IndexedDB)**: Unwraps the key into a **non-extractable `CryptoKey` held strictly in JS memory**, decrypts and indexes 70,000+ questions inside a Web Worker, and retains `bank.enc` in IndexedDB across 42-hour expirations so re-authentication never re-downloads the database.

---

## 1. Generate Cryptographic Keys & Passphrase Hashes (Linux)

Run on your local Linux machine (keys are never committed to Git):

```bash
# 1. Generate master encryption key into a chmod 0600 file (never printed)
npm run key:generate -- --key-file ./.secrets/master.key

# 2. Generate SESSION_SIGNING_SECRET and ADMIN_API_SECRET for Vercel
npm run key:generate -- --print-secrets

# 3. Generate a salted scrypt hash for your access passphrase
npm run key:generate -- --hash-passphrase --id cohort-2026
```

Keep `./.secrets/master.key` offline and add `.secrets/` to `.gitignore` if storing locally.

---

## 2. Encrypt & Verify `bank.json` Offline

Your Python pipeline produces `bank.json` (~40 MB, 70,000+ questions). Encrypt it without modifying or overwriting `bank.json`:

```bash
# Encrypt with gzip pre-compression (reduces ~40 MB JSON to ~7-10 MB)
npm run encrypt:bank -- \
  --input /path/to/bank.json \
  --out-dir ./dist-bank \
  --version 2026.12.15 \
  --compress gzip \
  --key-file ./.secrets/master.key

# Independently verify ciphertext SHA-256, plaintext SHA-256, schema, and tamper rejection
npm run verify:bank -- \
  --enc ./dist-bank/bank.enc \
  --manifest ./dist-bank/manifest.json \
  --key-file ./.secrets/master.key
```

---

## 3. Publish `bank.enc` and `manifest.json` to GitHub

1. Create a **public** GitHub repository (e.g. `org/question-bank-dist`).
2. Commit and push **only** `dist-bank/bank.enc` and `dist-bank/manifest.json`.
   - **Never** commit `bank.json`, `.secrets/`, or any `.key` / `.env` files.
3. Determine your public base URL:
   - **GitHub Raw**: `https://raw.githubusercontent.com/<org>/<repo>/main`
   - **jsDelivr CDN mirror (recommended for bandwidth & caching)**: `https://cdn.jsdelivr.net/gh/<org>/<repo>@main`

### GitHub Bandwidth & File-Size Notes
- GitHub enforces a **50 MB warning / 100 MB hard file limit** on Git objects. With `--compress gzip`, a 40 MB JSON file shrinks to **~7–10 MB**, staying well below both Git's 50 MB warning and jsDelivr's 50 MB GitHub proxy cap.
- `raw.githubusercontent.com` is not a commercial high-concurrency SLA CDN; sustained heavy traffic spikes can be throttled by GitHub. Using `cdn.jsdelivr.net/gh/<org>/<repo>@<version-tag>` offloads traffic onto global CDN edge nodes (and tagging releases like `@v2026.12.15` avoids stale CDN cache).

---

## 4. Configure Vercel Environment Variables

In **Vercel Project Settings -> Environment Variables**, configure:

| Variable | Description |
| :--- | :--- |
| `BANK_MASTER_KEY_B64` | Base64 contents of `./.secrets/master.key` (32 bytes). |
| `BANK_KEYRING_JSON` | *(Optional, for key rotation)* JSON map `{"2026.12.01":"<b64>","2026.12.15":"<b64>"}`. |
| `SESSION_SIGNING_SECRET` | Generated 32-byte base64 secret for HMAC-SHA-256 session tokens. |
| `ACCESS_PASSPHRASE_HASHES` | JSON array from `--hash-passphrase` (`[{"id":"cohort-2026","hash":"scrypt$..."}]`). |
| `ADMIN_API_SECRET` | Bearer secret authorizing `POST /api/admin/revoke`. |
| `ALLOWED_ORIGINS` | Your Vercel production domain, e.g. `https://app.yourdomain.com`. |
| `KV_REST_API_URL` & `KV_REST_API_TOKEN` | *(Strongly recommended for production)* Upstash Redis / Vercel KV REST credentials for durable cross-instance revocation, replay `jti` tracking, and rate limiting. |
| `VITE_GITHUB_BANK_BASE_URL` | Public GitHub/jsDelivr URL hosting `manifest.json` and `bank.enc`. |

---

## 5. Key Rotation Workflow

1. Generate a new 256-bit key and encrypt the new `bank.json` with `--version 2027.01.01`.
2. Add the new key to `BANK_KEYRING_JSON` alongside the previous version key so active clients mid-transition can still decrypt cached versions until they sync.
3. Push the updated `manifest.json` + `bank.enc` to GitHub. Clients automatically detect the version bump, stream the new encrypted file, verify SHA-256, and atomically swap IndexedDB.

---

## 6. Security Properties & Explicit Limitations

- **Server-Authoritative 42-Hour Expiration**: Expiration (`issuedAt + 42h`) is computed and HMAC-signed on Vercel. The browser clock is never trusted for access decisions.
- **No Key Persistence**: The unwrapped `CryptoKey` (`extractable: false`) and session token exist strictly in JS memory. Neither IndexedDB nor `localStorage` stores plaintext keys or tokens.
- **Zero Re-Download on Re-Authentication**: After 42 hours, only `/api/access/request` + `/api/key/authorize` (< 2 KB total) run; the cached `bank.enc` in IndexedDB is reused immediately.
- **Known Client-Side Decryption Limitation (No True Browser DRM)**: Once an authorized browser decrypts the question bank in memory to render questions, a motivated authorized user inspecting browser memory or DOM output can capture plaintext while their session is active. The 42-hour restriction and admin revocation govern **future key issuance, renewal, and offline access**, not plaintext already copied during an active session.

---

## 7. Security & Pipeline Testing

Run the automated test suite verifying AES-256-GCM encryption, tampered ciphertext/tag rejection, ECDH key-wrapping, 42-hour server expiration, renewal rotation, and admin revocation:

```bash
npm run test:pipeline
```

---

## 8. Using This Pipeline as a Database for Another Project

You can treat this Vercel deployment as your central **Key & Session Authority** while another web app (e.g., a quiz portal, mobile PWA, or Next.js/React app) consumes the encrypted GitHub database directly:

1. **Compress & Publish Your Database**:
   - Encrypt with `--compress gzip` (shrinks ~40 MB JSON down to ~7–10 MB).
   - Push `bank.enc` and `manifest.json` to your public GitHub repository.
2. **Configure Cross-Origin & GitHub Link on Vercel**:
   - `ALLOWED_ORIGINS`: Set to your other app's domain (e.g., `https://quiz-app.vercel.app`).
   - `GITHUB_BANK_URL`: Your GitHub raw or jsDelivr URL (e.g., `https://cdn.jsdelivr.net/gh/org/repo@main`).
   - `BANK_MASTER_KEY_B64`: Stays strictly on the Vercel server.
3. **Call from Your Other App (`src/sdk/vaultbankClient.ts`)**:
   - Copy `src/sdk/vaultbankClient.ts` into your other project.
   - Initialize `createVaultBankClient({ apiBaseUrl: 'https://your-vault.vercel.app', githubDatabaseUrl: '...' })` (or omit `githubDatabaseUrl` to auto-discover it via `GET /api/pipeline/config`).
   - Call `authenticate(userId, passphrase)` -> `unlockDatabase()` -> `query({ subject, difficulty, limit })`.
   - Your other app downloads `bank.enc` directly from GitHub into IndexedDB once per version, unwraps the ephemeral ECDH key from Vercel, decompresses `gzip` in browser memory, and queries locally at zero ongoing Vercel bandwidth cost.

