import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { isPassphraseConfigured, verifyUserPassphrase } from '../api/_lib/auth.ts';
import {
  appendRowToRawPayload,
  deleteRowFromRawPayload,
  extractNormalizedQuestionsFromPayload,
  inspectAutoDataset,
  updateRowInRawPayload,
} from '../src/lib/autoDatasetDetector.ts';
import { parseCsvTable, serializeCsvTable } from '../src/lib/csvCodec.ts';
import { parseJsonTable, serializeJsonTable } from '../src/lib/jsonTableCodec.ts';
import {
  buildExtractedDatasetBundle,
  decryptLegacyEncryptedBank,
  encryptBankClientSide,
  generateRandomMasterKeyB64,
  parseLegacyEnvText,
  resolveImmutableGitHubRawBaseUrl,
  verifyEncryptedBankRoundTrip,
} from '../src/lib/legacyBankExtractor.ts';
import {
  sealKeystoreProfiles,
  unsealKeystoreProfiles,
  type SavedVaultDbProfile,
} from '../src/lib/keychainVault.ts';
import { applySqlTableToRawPayload, rawPayloadToSqlTable } from '../src/lib/sqlDatasetCodec.ts';
import { executeSqlBatch, type SqlTableState } from '../src/lib/sqlEngine.ts';
import { detectRawSchemaMode, rebuildRawPayload } from '../src/shared/bankNormalizer.ts';
import { SAMPLE_QUESTION_BANK_PAYLOAD } from '../src/shared/sample-bank-data.ts';
import { encryptBankBuffer } from '../tools/encrypt-bank.ts';
import { decryptAndVerifyBankBuffer } from '../tools/verify-decrypt-bank.ts';
import {
  assertValidBranch,
  assertValidOwnerRepo,
  commitRepoChanges,
  readRepoFile,
  sanitizeRepoPath,
  uploadRepoBlobChunk,
} from '../api/_lib/githubDb.ts';
import {
  consumeOAuthState,
  createOAuthState,
  getExpectedOrigin,
  isAllowedRequestOrigin,
  sealSessionCookie,
  unsealSessionCookie,
} from '../api/_lib/oauth.ts';
import {
  registerLocalDemoBankAdapter,
  validateAndNormalizeBankSourceUrl,
} from '../api/_lib/bankApi.ts';
import bankRouterHandler from '../api/bank/[...slug].ts';
import accessRequestHandler from '../api/access/request.ts';
import type { ApiRequest, ApiResponse } from '../api/_lib/http.ts';

test('CSV codec round-trips quoted commas, escaped quotes, and typed primitives', () => {
  const csv = [
    'id,name,notes,amount,paid',
    '1,"Lovelace, Ada","She said ""hello""",240.5,true',
    '2,Grace Hopper,Compiler lead,89,false',
  ].join('\n');

  const parsed = parseCsvTable(csv);
  assert.deepEqual(parsed.columns, ['id', 'name', 'notes', 'amount', 'paid']);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].id, 1);
  assert.equal(parsed.rows[0].name, 'Lovelace, Ada');
  assert.equal(parsed.rows[0].notes, 'She said "hello"');
  assert.equal(parsed.rows[0].amount, 240.5);
  assert.equal(parsed.rows[0].paid, true);

  const reserialized = serializeCsvTable(parsed.columns, parsed.rows);
  const reparsed = parseCsvTable(reserialized);
  assert.deepEqual(reparsed.rows, parsed.rows);
});

test('JSON table codec supports array and wrapped collection schemas losslessly', () => {
  const wrapped = JSON.stringify({
    version: 2,
    rows: [
      { id: 10, title: 'Quantum Mechanics', active: true },
      { id: 11, title: 'Linear Algebra', active: false },
    ],
  });

  const parsed = parseJsonTable(wrapped);
  assert.deepEqual(parsed.columns, ['id', 'title', 'active']);
  assert.equal(parsed.wrapper.mode, 'wrapped');
  assert.equal(parsed.rows.length, 2);

  const out = serializeJsonTable(
    [...parsed.rows, { id: 12, title: 'Thermodynamics', active: true }],
    parsed.wrapper,
  );
  const obj = JSON.parse(out) as { version: number; rows: unknown[] };
  assert.equal(obj.version, 2);
  assert.equal(obj.rows.length, 3);
});

test('SQL engine executes SELECT, GROUP BY, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP across JSON and CSV tables', () => {
  const initialTables: SqlTableState[] = [
    {
      name: 'users',
      path: 'tables/users.json',
      format: 'json',
      columns: ['id', 'name', 'role', 'credits'],
      rows: [
        { id: 1, name: 'Ada', role: 'admin', credits: 100 },
        { id: 2, name: 'Grace', role: 'editor', credits: 80 },
        { id: 3, name: 'Alan', role: 'editor', credits: 60 },
      ],
    },
  ];

  const batch = `
    SHOW TABLES;
    INSERT INTO users (id, name, role, credits) VALUES (4, 'Margaret', 'admin', 140);
    UPDATE users SET credits = 90 WHERE name = 'Grace';
    DELETE FROM users WHERE id = 3;
    SELECT role, COUNT(*) AS total, SUM(credits) AS sum_credits FROM users GROUP BY role ORDER BY sum_credits DESC;
    CREATE TABLE metrics.csv (id INT, label TEXT, val NUMBER);
    INSERT INTO metrics.csv (id, label, val) VALUES (1, 'uptime', 99.9);
    ALTER TABLE metrics.csv ADD COLUMN unit TEXT;
  `;

  const { results, finalTables } = executeSqlBatch(batch, initialTables);
  assert.equal(results.length, 8);
  assert.equal(results[0].kind, 'meta');
  assert.equal(results[1].affectedRows, 1);
  assert.equal(results[2].affectedRows, 1);
  assert.equal(results[3].affectedRows, 1);

  const groupResult = results[4];
  assert.equal(groupResult.rows.length, 2);
  assert.equal(groupResult.rows[0].role, 'admin');
  assert.equal(groupResult.rows[0].total, 2);
  assert.equal(groupResult.rows[0].sum_credits, 240);

  const metricsTbl = finalTables.get('tables/metrics.csv');
  assert.ok(metricsTbl);
  assert.deepEqual(metricsTbl.columns, ['id', 'label', 'val', 'unit']);
  assert.equal(metricsTbl.rows.length, 1);

  const dropRes = executeSqlBatch('DROP TABLE metrics.csv;', [...finalTables.values()]);
  assert.equal(dropRes.results[0].droppedPaths[0], 'tables/metrics.csv');
  assert.equal(dropRes.finalTables.has('tables/metrics.csv'), false);
});

test('Vercel-stateless OAuth state, sealed session cookie, and GitHub path guards enforce security invariants', async () => {
  const { state, nonce } = createOAuthState();
  assert.equal(await consumeOAuthState(state, 'wrong-nonce'), false);
  // Single-use already consumed on attempt above
  assert.equal(await consumeOAuthState(state, nonce), false);

  const fresh = createOAuthState();
  assert.equal(await consumeOAuthState(fresh.state, fresh.nonce), true);
  assert.equal(await consumeOAuthState(fresh.state, fresh.nonce), false);

  const sealed = sealSessionCookie('gho_test_token_123', {
    login: 'octocat',
    name: 'Octocat',
    avatarUrl: null,
    htmlUrl: 'https://github.com/octocat',
  });
  const unsealed = unsealSessionCookie(sealed);
  assert.ok(unsealed);
  assert.equal(unsealed.accessToken, 'gho_test_token_123');
  assert.equal(unsealed.user.login, 'octocat');
  // Tampered ciphertext rejected
  assert.equal(unsealSessionCookie(sealed.slice(0, -2) + 'xx'), null);

  assert.throws(() => assertValidOwnerRepo('../evil', 'repo'));
  assert.throws(() => assertValidBranch('main..evil'));
  assert.throws(() => sanitizeRepoPath('../../etc/passwd'));
  assert.equal(sanitizeRepoPath('/tables/users.json'), 'tables/users.json');

  const validReq: ApiRequest = { headers: { origin: getExpectedOrigin() } };
  const badReq: ApiRequest = { headers: { origin: 'https://evil.example.com' } };
  const missingReq: ApiRequest = { headers: {} };
  assert.equal(isAllowedRequestOrigin(validReq), true);
  assert.equal(isAllowedRequestOrigin(badReq), false);
  assert.equal(isAllowedRequestOrigin(missingReq), false);
});

test('Legacy .env extractor parses old configs, cross-decrypts Node/WebCrypto bank.enc, exports JSON/CSV/SQL, and supports VAULT_PASSPHRASE fallback', async () => {
  const keyA = generateRandomMasterKeyB64();
  const keyB = generateRandomMasterKeyB64();

  const legacyEnv = [
    '# Legacy Vercel VaultBank deployment env',
    'GITHUB_BANK_URL="https://github.com/apilbhandarimss/DB_Compresed/tree/main/dist-bank"',
    `GITHUB_DATABASES_JSON='{"default":"https://cdn.jsdelivr.net/gh/org/bank@main","archive":"http://insecure.example.com/bad"}'`,
    `BANK_MASTER_KEY_B64=${keyA}`,
    `BANK_KEYRING_JSON='{"2026.12.01":"${keyB}","2026.12.16":"${keyA}"}'`,
    'VAULT_PASSPHRASE="legacy-cohort-passphrase"',
  ].join('\n');

  const parsedEnv = parseLegacyEnvText(legacyEnv);
  assert.equal(parsedEnv.masterKeyB64, keyA);
  assert.equal(parsedEnv.keyring['2026.12.01'], keyB);
  assert.equal(parsedEnv.databases.length, 2);
  assert.equal(
    parsedEnv.databases[1].url,
    'https://raw.githubusercontent.com/apilbhandarimss/DB_Compresed/main/dist-bank',
  );
  assert.equal(parsedEnv.warnings.length, 1);

  // 1. Encrypt with Node CLI helper -> decrypt with browser-side extractor using keyring
  const rawPayloadBuffer = Buffer.from(JSON.stringify(SAMPLE_QUESTION_BANK_PAYLOAD), 'utf8');
  const nodeEncrypted = encryptBankBuffer({
    plaintextJson: rawPayloadBuffer,
    masterKey: Buffer.from(keyB, 'base64'),
    bankVersion: '2026.12.01',
    compression: 'gzip',
  });

  const extracted = await decryptLegacyEncryptedBank({
    manifest: nodeEncrypted.manifest,
    ciphertextBuffer: new Uint8Array(nodeEncrypted.ciphertextWithTag),
    masterKeyB64: keyA, // Intentionally different from keyB so keyring version resolution is verified
    keyring: parsedEnv.keyring,
  });

  assert.deepEqual(extracted.rawPayload, SAMPLE_QUESTION_BANK_PAYLOAD);
  assert.ok(extracted.questions.length >= 5);

  // Wrong key strictly fails GCM verification
  await assert.rejects(
    decryptLegacyEncryptedBank({
      manifest: nodeEncrypted.manifest,
      ciphertextBuffer: new Uint8Array(nodeEncrypted.ciphertextWithTag),
      masterKeyB64: keyA,
    }),
  );

  // 2. Build JSON / CSV / SQL extraction bundle & test SQL + CSV integrity
  const bundle = buildExtractedDatasetBundle({
    rawPayload: extracted.rawPayload,
    questions: extracted.questions,
    bankVersion: extracted.manifest.bankVersion,
    baseName: 'legacy_qbank',
    splitBySubject: true,
  });

  const origFile = bundle.find((f) => f.path === 'legacy_qbank.original.json');
  const jsonFile = bundle.find((f) => f.path === 'tables/legacy_qbank.json');
  const csvFile = bundle.find((f) => f.path === 'tables/legacy_qbank.csv');
  const sqlFile = bundle.find((f) => f.path === 'migrations/legacy_qbank.sql');

  assert.ok(origFile && jsonFile && csvFile && sqlFile);
  assert.deepEqual(JSON.parse(origFile.content), SAMPLE_QUESTION_BANK_PAYLOAD);

  const parsedCsv = parseCsvTable(csvFile.content);
  assert.equal(parsedCsv.rows.length, extracted.questions.length);
  assert.ok(sqlFile.content.includes('CREATE TABLE IF NOT EXISTS legacy_qbank'));
  assert.ok(sqlFile.content.includes('INSERT INTO legacy_qbank'));

  // 3. Re-encrypt in browser Web Crypto -> verify using Node CLI verifier
  const clientEncrypted = await encryptBankClientSide({
    plaintextJsonText: origFile.content,
    masterKeyB64: keyA,
    bankVersion: '2026.12.16',
    compression: 'gzip',
  });

  const nodeVerified = decryptAndVerifyBankBuffer(
    Buffer.from(clientEncrypted.ciphertextBytes),
    clientEncrypted.manifest,
    Buffer.from(keyA, 'base64'),
  );
  assert.deepEqual(nodeVerified.rawPayload, SAMPLE_QUESTION_BANK_PAYLOAD);

  // 4. VAULT_PASSPHRASE server fallback works cleanly when ACCESS_PASSPHRASE_HASHES is unset
  const prevHashes = process.env.ACCESS_PASSPHRASE_HASHES;
  const prevVaultPass = process.env.VAULT_PASSPHRASE;
  delete process.env.ACCESS_PASSPHRASE_HASHES;
  process.env.VAULT_PASSPHRASE = 'old-env-passphrase-secret';
  try {
    assert.equal(await isPassphraseConfigured(), true);
    const okAuth = await verifyUserPassphrase('old-env-passphrase-secret');
    assert.equal(okAuth.valid, true);
    assert.equal(okAuth.credentialId, 'vault-passphrase');
    const badAuth = await verifyUserPassphrase('wrong-passphrase');
    assert.equal(badAuth.valid, false);
  } finally {
    if (prevHashes !== undefined) process.env.ACCESS_PASSPHRASE_HASHES = prevHashes;
    else delete process.env.ACCESS_PASSPHRASE_HASHES;
    if (prevVaultPass !== undefined) process.env.VAULT_PASSPHRASE = prevVaultPass;
    else delete process.env.VAULT_PASSPHRASE;
  }
});

test('Encrypted GitHub account keychain seals and unseals master keys for external links and private repos', async () => {
  const key1 = generateRandomMasterKeyB64();
  const key2 = generateRandomMasterKeyB64();

  const profiles: SavedVaultDbProfile[] = [
    {
      id: 'prof-1',
      label: 'Public CDN Bank',
      sourceType: 'url',
      sourceUrl: 'https://cdn.jsdelivr.net/gh/org/bank@main',
      masterKeyB64: key1,
      updatedAt: '2026-12-16T00:00:00.000Z',
    },
    {
      id: 'prof-2',
      label: 'Private Repo Bank',
      sourceType: 'github',
      repoOwner: 'apilbhandarimss',
      repoName: 'private-qbank',
      branch: 'main',
      manifestPath: 'dist-bank/manifest.json',
      encPath: 'dist-bank/bank.enc',
      masterKeyB64: key2,
      updatedAt: '2026-12-16T00:00:00.000Z',
    },
  ];

  const envelope = await sealKeystoreProfiles(profiles, 'strong-vault-passphrase');
  assert.equal(envelope.kdf, 'PBKDF2-SHA256');
  assert.equal(envelope.cipher, 'AES-256-GCM');
  assert.equal(envelope.profileCount, 2);
  // Plaintext keys must never appear in serialized envelope
  assert.equal(JSON.stringify(envelope).includes(key1), false);
  assert.equal(JSON.stringify(envelope).includes(key2), false);

  const decrypted = await unsealKeystoreProfiles(envelope, 'strong-vault-passphrase');
  assert.deepEqual(decrypted, profiles);

  await assert.rejects(unsealKeystoreProfiles(envelope, 'wrong-passphrase'));
  await assert.rejects(
    unsealKeystoreProfiles({ ...envelope, aad: 'tampered-aad' }, 'strong-vault-passphrase'),
  );
});

test('Direct .enc editor workflow decrypts, edits, re-encrypts, and verifies round-trip decryption before pushing', async () => {
  const keyB64 = generateRandomMasterKeyB64();
  const initialJson = JSON.stringify([
    { id: 1, name: 'Physics', active: true },
    { id: 2, name: 'Chemistry', active: true },
  ]);

  const initialBundle = await encryptBankClientSide({
    plaintextJsonText: initialJson,
    masterKeyB64: keyB64,
    bankVersion: '2026.12.16',
    compression: 'gzip',
    encryptedFileName: 'custom.enc',
    allowAnyPayload: true,
  });

  const decrypted = await decryptLegacyEncryptedBank({
    manifest: initialBundle.manifest,
    ciphertextBuffer: initialBundle.ciphertextBytes,
    masterKeyB64: keyB64,
    allowAnyPayload: true,
  });
  assert.equal(decrypted.plaintextJsonText, initialJson);

  const editedRows = JSON.parse(decrypted.plaintextJsonText) as Array<Record<string, unknown>>;
  editedRows.push({ id: 3, name: 'Mathematics', active: true });
  const editedJson = `${JSON.stringify(editedRows, null, 2)}\n`;

  const updatedBundle = await encryptBankClientSide({
    plaintextJsonText: editedJson,
    masterKeyB64: keyB64,
    bankVersion: '2026.12.16-rev1',
    compression: 'gzip',
    encryptedFileName: 'custom.enc',
    allowAnyPayload: true,
  });

  const verified = await verifyEncryptedBankRoundTrip({
    bundle: updatedBundle,
    masterKeyB64: keyB64,
    expectedPlaintextText: editedJson,
    allowAnyPayload: true,
  });
  assert.equal(verified.verified, true);
  assert.equal(verified.plaintextSha256, updatedBundle.manifest.plaintextSha256);

  const wrongKey = generateRandomMasterKeyB64();
  await assert.rejects(
    verifyEncryptedBankRoundTrip({
      bundle: updatedBundle,
      masterKeyB64: wrongKey,
      expectedPlaintextText: editedJson,
      allowAnyPayload: true,
    }),
  );
  await assert.rejects(
    verifyEncryptedBankRoundTrip({
      bundle: updatedBundle,
      masterKeyB64: keyB64,
      expectedPlaintextText: initialJson,
      allowAnyPayload: true,
    }),
  );
});

test('Nested .enc question workflow preserves exam/subject schema across add, edit options, delete, re-encrypt, and round-trip decrypt check', async () => {
  const keyB64 = generateRandomMasterKeyB64();
  const initialNested = {
    ioe: {
      mathematics: [
        {
          id: 'orig_math_1',
          chapter_no: '1.0',
          chapter: 'Algebra',
          question: 'What is $2 + 2$?',
          options: ['3', '4', '5', '6'],
          answer: '4',
        },
        {
          id: 'orig_math_delete',
          chapter_no: '1.0',
          chapter: 'Algebra',
          question: 'To be deleted',
          options: ['A', 'B'],
        },
      ],
    },
  };

  const initialBundle = await encryptBankClientSide({
    plaintextJsonText: JSON.stringify(initialNested),
    masterKeyB64: keyB64,
    bankVersion: '2026.12.16',
    compression: 'gzip',
  });

  const decrypted = await decryptLegacyEncryptedBank({
    manifest: initialBundle.manifest,
    ciphertextBuffer: initialBundle.ciphertextBytes,
    masterKeyB64: keyB64,
  });

  const schemaMode = detectRawSchemaMode(decrypted.rawPayload);
  assert.equal(schemaMode.kind, 'nested-exam-subject');
  assert.equal(decrypted.questions.length, 2);

  // Add user-format question, edit options on orig_math_1, and delete orig_math_delete
  const withoutDeleted = decrypted.questions.filter((q) => String(q.id) !== 'orig_math_delete');
  const editedQuestions = withoutDeleted.map((q) =>
    String(q.id) === 'orig_math_1'
      ? { ...q, options: ['3', '4 (correct)', '5', '6'], answer: '4 (correct)' }
      : q,
  );
  editedQuestions.unshift({
    id: '3cef6a446e41',
    exam: 'ioe',
    subject: 'mathematics',
    chapter_no: '1.1',
    chapter: 'Sets and logic',
    question:
      'On the set $A = \\{1, 2, 3\\}$, the relation $R = \\{(1,1), (2,2), (3,3), (1,2), (2,1), (2,3), (3,2)\\}$ is',
    options: [
      'an equivalence relation',
      'reflexive and transitive but not symmetric',
      'reflexive and symmetric but not transitive',
      'symmetric and transitive but not reflexive',
    ],
  });

  const rebuilt = rebuildRawPayload(editedQuestions, schemaMode) as Record<
    string,
    Record<string, Array<Record<string, unknown>>>
  >;
  assert.ok(rebuilt.ioe?.mathematics);
  assert.equal(rebuilt.ioe.mathematics.length, 2);
  assert.equal(rebuilt.ioe.mathematics[0].id, '3cef6a446e41');
  assert.deepEqual(rebuilt.ioe.mathematics[1].options, ['3', '4 (correct)', '5', '6']);

  const rebuiltJson = JSON.stringify(rebuilt);
  const reencrypted = await encryptBankClientSide({
    plaintextJsonText: rebuiltJson,
    masterKeyB64: keyB64,
    bankVersion: '2026.12.16-rev1',
    compression: 'gzip',
  });

  const verify = await verifyEncryptedBankRoundTrip({
    bundle: reencrypted,
    masterKeyB64: keyB64,
    expectedPlaintextText: rebuiltJson,
  });
  assert.equal(verify.verified, true);
  assert.equal(verify.questionCount, 2);
});

function invokeHandler(
  handler: (req: ApiRequest, res: ApiResponse) => Promise<void>,
  opts: {
    method?: string;
    url: string;
    headers?: Record<string, string>;
    body?: unknown;
    query?: Record<string, string | string[]>;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    let statusCode = 200;
    const responseHeaders = new Map<string, string | string[]>();
    const req: ApiRequest = {
      method: opts.method || 'GET',
      url: opts.url,
      headers: opts.headers || {},
      body: opts.body,
      query: opts.query,
    };
    const res: ApiResponse = {
      status(code: number) {
        statusCode = code;
        return res;
      },
      setHeader(name: string, value: string | string[]) {
        responseHeaders.set(name.toLowerCase(), value);
      },
      json(data: unknown) {
        resolve({ status: statusCode, body: (data || {}) as Record<string, unknown> });
      },
      end() {
        resolve({ status: statusCode, body: {} });
      },
    };
    handler(req, res).catch(reject);
  });
}

test('Passphrase Bank API enforces auth, blocks SSRF URLs, and supports query, add, option update, delete, and verified re-encryption', async () => {
  // SSRF checks
  assert.throws(() => validateAndNormalizeBankSourceUrl('http://raw.githubusercontent.com/a/b/c'));
  assert.throws(() => validateAndNormalizeBankSourceUrl('https://127.0.0.1:8080/bank'));
  assert.throws(() => validateAndNormalizeBankSourceUrl('https://169.254.169.254/latest/meta-data'));
  assert.throws(() => validateAndNormalizeBankSourceUrl('https://evil.example.com/bank'));
  assert.equal(
    validateAndNormalizeBankSourceUrl('https://github.com/org/repo/tree/main/dist-bank'),
    'https://raw.githubusercontent.com/org/repo/main/dist-bank',
  );

  const keyB64 = generateRandomMasterKeyB64();
  const keyBuf = Buffer.from(keyB64, 'base64');
  const prevMaster = process.env.BANK_MASTER_KEY_B64;
  const prevVaultPass = process.env.VAULT_PASSPHRASE;
  const prevHashes = process.env.ACCESS_PASSPHRASE_HASHES;
  const prevBankUrl = process.env.GITHUB_BANK_URL;

  delete process.env.ACCESS_PASSPHRASE_HASHES;
  delete process.env.GITHUB_BANK_URL;
  process.env.VAULT_PASSPHRASE = 'api-secret-passphrase';
  process.env.BANK_MASTER_KEY_B64 = keyB64;

  const seeded = encryptBankBuffer({
    plaintextJson: Buffer.from(
      JSON.stringify({
        ioe: {
          mathematics: [
            {
              id: 'math_existing_1',
              chapter_no: '1.0',
              chapter: 'Algebra',
              question: 'Solve $x + 1 = 3$',
              options: ['1', '2', '3', '4'],
              answer: '2',
            },
          ],
        },
      }),
      'utf8',
    ),
    masterKey: keyBuf,
    bankVersion: '2026.12.16',
    compression: 'gzip',
  });

  let currentManifest = seeded.manifest;
  let currentCipher = seeded.ciphertextWithTag;
  registerLocalDemoBankAdapter({
    get: () => ({ manifest: currentManifest, ciphertextWithTag: currentCipher }),
    set: (m, c) => {
      currentManifest = m;
      currentCipher = c;
    },
  });

  try {
    // 1. Missing or wrong passphrase rejected
    const noAuth = await invokeHandler(bankRouterHandler, {
      method: 'GET',
      url: '/api/bank/questions',
      query: { slug: ['questions'] },
    });
    assert.equal(noAuth.status, 401);

    const badPass = await invokeHandler(bankRouterHandler, {
      method: 'GET',
      url: '/api/bank/questions',
      headers: { 'x-vault-passphrase': 'wrong-passphrase' },
      query: { slug: ['questions'] },
    });
    assert.equal(badPass.status, 401);

    // 2. Add question via X-Vault-Passphrase using user's exact format
    const added = await invokeHandler(bankRouterHandler, {
      method: 'POST',
      url: '/api/bank/add',
      headers: { 'x-vault-passphrase': 'api-secret-passphrase' },
      query: { slug: ['add'] },
      body: {
        question: {
          id: '3cef6a446e41',
          chapter_no: '1.1',
          chapter: 'Sets and logic',
          question:
            'On the set $A = \\{1, 2, 3\\}$, the relation $R = \\{(1,1), (2,2), (3,3), (1,2), (2,1), (2,3), (3,2)\\}$ is',
          options: [
            'an equivalence relation',
            'reflexive and transitive but not symmetric',
            'reflexive and symmetric but not transitive',
            'symmetric and transitive but not reflexive',
          ],
        },
      },
    });
    assert.equal(added.status, 200);
    assert.equal(added.body.verified, true);
    assert.equal((added.body.stats as { totalQuestions: number }).totalQuestions, 2);

    // 3. Exchange passphrase for 42h Bearer token and query + update single option
    const tokenRes = await invokeHandler(accessRequestHandler, {
      method: 'POST',
      url: '/api/access/request',
      body: { userId: 'cli-editor', passphrase: 'api-secret-passphrase' },
    });
    assert.equal(tokenRes.status, 200);
    const bearer = `Bearer ${String(tokenRes.body.sessionToken)}`;

    const searchRes = await invokeHandler(bankRouterHandler, {
      method: 'GET',
      url: '/api/bank/questions?search=Sets&page=1&pageSize=10',
      headers: { authorization: bearer },
      query: { slug: ['questions'] },
    });
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.body.totalMatched, 1);
    assert.equal(
      ((searchRes.body.items as Array<{ id: string }>)[0]).id,
      '3cef6a446e41',
    );

    const updateRes = await invokeHandler(bankRouterHandler, {
      method: 'PATCH',
      url: '/api/bank/update',
      headers: { authorization: bearer },
      query: { slug: ['update'] },
      body: {
        id: '3cef6a446e41',
        optionUpdates: { '2': 'reflexive and symmetric only (not transitive)' },
        answer: 'reflexive and symmetric only (not transitive)',
      },
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.body.verified, true);

    // 4. Delete original question via DELETE /api/bank/delete
    const delRes = await invokeHandler(bankRouterHandler, {
      method: 'DELETE',
      url: '/api/bank/delete',
      headers: { authorization: bearer },
      query: { slug: ['delete'] },
      body: { id: 'math_existing_1' },
    });
    assert.equal(delRes.status, 200);
    assert.equal((delRes.body.stats as { totalQuestions: number }).totalQuestions, 1);

    // 5. Verify final .enc + manifest decrypts cleanly in Node and preserves nested schema
    const verifiedFinal = decryptAndVerifyBankBuffer(currentCipher, currentManifest, keyBuf);
    assert.equal(verifiedFinal.questions.length, 1);
    assert.equal(verifiedFinal.questions[0].id, '3cef6a446e41');
    assert.equal(
      verifiedFinal.questions[0].options[2],
      'reflexive and symmetric only (not transitive)',
    );
    assert.equal(verifiedFinal.questions[0].answer, 'reflexive and symmetric only (not transitive)');
  } finally {
    keyBuf.fill(0);
    if (prevMaster !== undefined) process.env.BANK_MASTER_KEY_B64 = prevMaster;
    else delete process.env.BANK_MASTER_KEY_B64;
    if (prevVaultPass !== undefined) process.env.VAULT_PASSPHRASE = prevVaultPass;
    else delete process.env.VAULT_PASSPHRASE;
    if (prevHashes !== undefined) process.env.ACCESS_PASSPHRASE_HASHES = prevHashes;
    else delete process.env.ACCESS_PASSPHRASE_HASHES;
    if (prevBankUrl !== undefined) process.env.GITHUB_BANK_URL = prevBankUrl;
    else delete process.env.GITHUB_BANK_URL;
  }
});

test('Auto-dataset detector builds tables for arbitrary nested data and enables Load Questions only when question format matches', () => {
  // 1. Arbitrary nested unknown JSON (non-question)
  const nestedInventory = {
    east: {
      sensors: [
        { sku: 'TEMP-01', temp_c: 23.5, calibrated: true },
        { sku: 'HUM-02', temp_c: 24.0, calibrated: false, notes: 'spare' },
      ],
    },
  };
  const invAnalysis = inspectAutoDataset(nestedInventory);
  assert.equal(invAnalysis.shape.kind, 'nested-map');
  assert.deepEqual(invAnalysis.groupColumns, ['_group', '_subgroup']);
  assert.deepEqual(invAnalysis.columns, ['sku', 'temp_c', 'calibrated', 'notes']);
  assert.equal(invAnalysis.totalRows, 2);
  assert.equal(invAnalysis.questionDetection.detected, false);

  const editedInv = updateRowInRawPayload(nestedInventory, invAnalysis, 0, {
    ...invAnalysis.rows[0],
    temp_c: 25.1,
  }) as typeof nestedInventory;
  assert.equal(editedInv.east.sensors[0].temp_c, 25.1);

  const appendedInv = appendRowToRawPayload(nestedInventory, invAnalysis, {
    sku: 'PRES-03',
    temp_c: 21.0,
    calibrated: true,
  }) as typeof nestedInventory;
  assert.equal(appendedInv.east.sensors.length, 3);

  const deletedInv = deleteRowFromRawPayload(nestedInventory, invAnalysis, 1) as typeof nestedInventory;
  assert.equal(deletedInv.east.sensors.length, 1);

  // 2. Single question object in exact user format
  const singleQuestionObj = {
    id: '3cef6a446e41',
    chapter_no: '1.1',
    chapter: 'Sets and logic',
    question:
      'On the set $A = \\{1, 2, 3\\}$, the relation $R = \\{(1,1), (2,2), (3,3), (1,2), (2,1), (2,3), (3,2)\\}$ is',
    options: [
      'an equivalence relation',
      'reflexive and transitive but not symmetric',
      'reflexive and symmetric but not transitive',
      'symmetric and transitive but not reflexive',
    ],
  };

  const singleAnalysis = inspectAutoDataset(singleQuestionObj);
  assert.equal(singleAnalysis.shape.kind, 'object');
  assert.deepEqual(singleAnalysis.columns, [
    'id',
    'chapter_no',
    'chapter',
    'question',
    'options',
  ]);
  assert.equal(singleAnalysis.totalRows, 1);
  assert.equal(singleAnalysis.questionDetection.detected, true);

  const normalizedSingle = extractNormalizedQuestionsFromPayload(singleQuestionObj);
  assert.equal(normalizedSingle.length, 1);
  assert.equal(normalizedSingle[0].id, '3cef6a446e41');
  assert.equal(normalizedSingle[0].chapter_no, '1.1');
  assert.equal(normalizedSingle[0].options.length, 4);

  // 3. Nested question bank
  const nestedQBank = inspectAutoDataset(SAMPLE_QUESTION_BANK_PAYLOAD);
  assert.equal(nestedQBank.questionDetection.detected, true);
  assert.ok(nestedQBank.columns.includes('question'));
  assert.ok(nestedQBank.columns.includes('options'));
});

test('SQL Console runs SELECT, GROUP BY, INSERT, UPDATE, DELETE, ALTER TABLE on decrypted .enc data and re-encrypts losslessly', async () => {
  const masterKeyB64 = generateRandomMasterKeyB64();
  const initialJson = JSON.stringify(SAMPLE_QUESTION_BANK_PAYLOAD);
  const encrypted = await encryptBankClientSide({
    plaintextJsonText: initialJson,
    masterKeyB64,
    bankVersion: '1.0.0',
    compression: 'gzip',
    allowAnyPayload: true,
  });

  // Decrypt .enc with master key
  const decrypted = await decryptLegacyEncryptedBank({
    ciphertextBuffer: encrypted.ciphertextBytes,
    masterKeyB64,
    manifest: encrypted.manifest,
    allowAnyPayload: true,
  });

  const { table, binding } = rawPayloadToSqlTable(
    decrypted.rawPayload,
    'bank',
    'dist-bank/bank.enc',
  );
  const initialCount = table.rows.length;
  assert.ok(initialCount > 0);
  assert.ok(table.columns.includes('_group'));
  assert.ok(table.columns.includes('_subgroup'));

  // Run SQL queries and mutations against the decrypted .enc table
  const sqlScript = [
    'SELECT COUNT(*) AS total FROM bank;',
    'SELECT _group, COUNT(*) AS cnt FROM bank GROUP BY _group;',
    "INSERT INTO bank (_group, _subgroup, id, question, answer) VALUES ('Physics', 'Optics', 'sql-added-1', 'What is Snell law?', 'n1 sin(i) = n2 sin(r)');",
    "UPDATE bank SET difficulty = 'hard' WHERE id = 'sql-added-1';",
    'ALTER TABLE bank ADD COLUMN reviewed boolean;',
  ].join('\n');

  const exec = executeSqlBatch(sqlScript, [table]);
  assert.equal(exec.results.length, 5);
  assert.equal(exec.results[0].rows[0].total, initialCount);
  assert.ok(exec.results.some((r) => r.mutatedPaths.includes('dist-bank/bank.enc')));

  const updatedTable = exec.finalTables.get('dist-bank/bank.enc')!;
  assert.ok(updatedTable);
  assert.equal(updatedTable.rows.length, initialCount + 1);
  assert.ok(updatedTable.columns.includes('reviewed'));

  const insertedRow = updatedTable.rows.find((r) => r.id === 'sql-added-1');
  assert.ok(insertedRow);
  assert.equal(insertedRow.difficulty, 'hard');
  assert.equal(insertedRow._group, 'Physics');
  assert.equal(insertedRow._subgroup, 'Optics');

  // Reconstruct original nested payload structure and re-encrypt + verify round-trip
  const reconstructed = applySqlTableToRawPayload(binding, updatedTable) as Record<
    string,
    Record<string, Array<Record<string, unknown>>>
  >;
  assert.ok(reconstructed.Physics?.Optics?.some((q) => q.id === 'sql-added-1'));

  const reconstructedJson = JSON.stringify(reconstructed);
  const reencrypted = await encryptBankClientSide({
    plaintextJsonText: reconstructedJson,
    masterKeyB64,
    bankVersion: '1.0.1',
    compression: 'gzip',
    allowAnyPayload: true,
  });

  const verification = await verifyEncryptedBankRoundTrip({
    bundle: reencrypted,
    masterKeyB64,
    expectedPlaintextText: reconstructedJson,
    allowAnyPayload: true,
  });
  assert.equal(verification.verified, true);
  assert.equal(verification.questionCount, initialCount + 1);
});

test('Adding a question preserves wrapped-key schemas and produces verifiable re-encrypted commit payloads', async () => {
  const keyB64 = generateRandomMasterKeyB64();
  const initialWrapped = {
    source: 'vault-test',
    items: [
      {
        id: 'q1',
        subject: 'Mathematics',
        chapter: 'Calculus',
        question: 'Derivative of $x^2$?',
        options: ['x', '2x', 'x^2', '2'],
        answer: '2x',
      },
    ],
  };

  const schemaMode = detectRawSchemaMode(initialWrapped);
  assert.equal(schemaMode.kind, 'wrapped-questions');
  if (schemaMode.kind === 'wrapped-questions') {
    assert.equal(schemaMode.key, 'items');
  }

  const existing = extractNormalizedQuestionsFromPayload(initialWrapped);
  const added = [
    {
      id: 'q2',
      subject: 'Physics',
      chapter: 'Kinematics',
      question: 'SI unit of velocity?',
      options: ['m/s', 'm/s^2', 'N', 'J'],
      answer: 'm/s',
    },
    ...existing,
  ];

  const rebuilt = rebuildRawPayload(added, schemaMode) as {
    source: string;
    items: Array<{ id: string }>;
  };
  assert.equal(rebuilt.source, 'vault-test');
  assert.equal(rebuilt.items.length, 2);
  assert.equal(rebuilt.items[0].id, 'q2');

  const jsonText = JSON.stringify(rebuilt);
  const reencrypted = await encryptBankClientSide({
    plaintextJsonText: jsonText,
    masterKeyB64: keyB64,
    bankVersion: '2026.12.16-add1',
    compression: 'gzip',
    allowAnyPayload: true,
  });

  const verification = await verifyEncryptedBankRoundTrip({
    bundle: reencrypted,
    masterKeyB64: keyB64,
    expectedPlaintextText: jsonText,
    allowAnyPayload: true,
  });
  assert.equal(verification.verified, true);
});

test('Chunked Git blob upload, atomic commit assembly, and ranged file reads bypass 4.5 MB limits losslessly', async () => {
  // Simulate a 6.45 MB binary .enc payload split across 1.8 MB raw chunks (2.4M base64 chars each)
  const rawPayload = crypto.randomBytes(6_450_000);
  const fullB64 = rawPayload.toString('base64');
  const CHUNK_B64_CHARS = 2_400_000;

  const storedBlobs = new Map<string, string>();
  let committedBlobSha = '';
  const origFetch = globalThis.fetch;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    const jsonResp = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

    if (url.endsWith('/git/blobs') && method === 'POST') {
      const body = JSON.parse(String(init?.body || '{}')) as { content: string };
      const sha = crypto.createHash('sha1').update(body.content).digest('hex');
      storedBlobs.set(sha, body.content);
      return jsonResp({ sha }, 201);
    }

    if (url.includes('/git/blobs/') && method === 'GET') {
      const sha = url.split('/git/blobs/')[1].split('?')[0];
      const content = storedBlobs.get(sha) || '';
      return jsonResp({ sha, encoding: 'base64', content, size: Buffer.from(content, 'base64').byteLength });
    }

    if (url.includes('/git/ref/heads/main') && method === 'GET') {
      return jsonResp({ object: { sha: '1111111111111111111111111111111111111111' } });
    }
    if (url.includes('/git/commits/1111111111111111111111111111111111111111') && method === 'GET') {
      return jsonResp({ tree: { sha: '2222222222222222222222222222222222222222' } });
    }
    if (url.endsWith('/git/trees') && method === 'POST') {
      const body = JSON.parse(String(init?.body || '{}')) as {
        tree: Array<{ path: string; sha: string | null }>;
      };
      const encEntry = body.tree.find((t) => t.path === 'dist-bank/bank.enc');
      committedBlobSha = encEntry?.sha || '';
      return jsonResp({ sha: '3333333333333333333333333333333333333333' }, 201);
    }
    if (url.endsWith('/git/commits') && method === 'POST') {
      return jsonResp({
        sha: '4444444444444444444444444444444444444444',
        html_url: 'https://github.com/org/repo/commit/4444444',
      }, 201);
    }
    if (url.includes('/git/refs/heads/main') && method === 'PATCH') {
      return jsonResp({ object: { sha: '4444444444444444444444444444444444444444' } });
    }
    if (url.includes('/contents/dist-bank/bank.enc') && method === 'GET') {
      return jsonResp({ type: 'file', sha: committedBlobSha, size: rawPayload.byteLength });
    }

    throw new Error(`Unexpected fetch URL in mock: ${method} ${url}`);
  }) as typeof fetch;

  try {
    const token = 'test_oauth_token_large_upload';
    const chunkShas: string[] = [];
    for (let i = 0; i < fullB64.length; i += CHUNK_B64_CHARS) {
      const chunkRes = await uploadRepoBlobChunk(token, {
        owner: 'org',
        repo: 'repo',
        chunkBase64: fullB64.slice(i, i + CHUNK_B64_CHARS),
      });
      chunkShas.push(chunkRes.chunkBlobSha);
    }
    assert.equal(chunkShas.length, 4);

    // Clear cache effect test: commit with a slightly different token hash still fetches chunk blobs from GitHub cleanly
    const commitRes = await commitRepoChanges('other_token_cold_lambda_path', {
      owner: 'org',
      repo: 'repo',
      branch: 'main',
      message: 'vault: push 6.45 MB bank via chunks',
      changes: [
        { path: 'dist-bank/bank.enc', action: 'upsert', chunkBlobShas: chunkShas },
        { path: 'dist-bank/manifest.json', action: 'upsert', content: '{"bankVersion":"2026.12.16"}', encoding: 'utf8' },
      ],
    });
    assert.equal(commitRes.filesCommitted, 2);
    assert.ok(committedBlobSha);
    assert.equal(storedBlobs.get(committedBlobSha), fullB64);

    // Verify ranged chunk reads reconstruct the exact binary buffer
    const readSlices: Buffer[] = [];
    let offset = 0;
    let totalBytes = Infinity;
    while (offset < totalBytes) {
      const slice = await readRepoFile('other_token_cold_lambda_path', 'org', 'repo', 'main', 'dist-bank/bank.enc', 'base64', {
        offset,
        length: 1_800_000,
      });
      totalBytes = slice.totalBytes ?? slice.size;
      const buf = Buffer.from(slice.content, 'base64');
      readSlices.push(buf);
      offset += slice.length ?? buf.byteLength;
    }
    const stitched = Buffer.concat(readSlices);
    assert.equal(Buffer.compare(stitched, rawPayload), 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('resolveImmutableGitHubRawBaseUrl pins branch raw URLs to immutable commit SHA to prevent manifest/enc cache skew', async () => {
  const origFetch = globalThis.fetch;
  const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  globalThis.fetch = (async () => new Response(`${sha}\n`, { status: 200 })) as typeof fetch;
  try {
    const pinned = await resolveImmutableGitHubRawBaseUrl(
      'https://raw.githubusercontent.com/apilbhandarimss/DB_Compresed/main/dist-bank',
    );
    assert.equal(
      pinned,
      `https://raw.githubusercontent.com/apilbhandarimss/DB_Compresed/${sha}/dist-bank`,
    );

    const alreadyPinned = await resolveImmutableGitHubRawBaseUrl(
      `https://raw.githubusercontent.com/apilbhandarimss/DB_Compresed/${sha}/dist-bank`,
    );
    assert.equal(
      alreadyPinned,
      `https://raw.githubusercontent.com/apilbhandarimss/DB_Compresed/${sha}/dist-bank`,
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

