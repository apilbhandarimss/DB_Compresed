import { useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  Database,
  Edit3,
  Rocket,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';

export type WalkthroughTargetSection = 'gitdb' | 'cache' | 'pipeline' | 'security';

interface WalkthroughStep {
  id: string;
  title: string;
  summary: string;
  checklist: string[];
  codeSnippet?: {
    label: string;
    code: string;
  };
  tip: string;
  actionLabel?: string;
  targetSection?: WalkthroughTargetSection;
  icon: typeof Terminal;
}

const STEPS: WalkthroughStep[] = [
  {
    id: 'clone-local',
    title: '1. Clone & Encrypt Locally',
    summary:
      'Everyone runs their own copy of this repo. Clone it, generate your 256-bit master key, and encrypt your JSON bank into dist-bank/bank.enc + manifest.json.',
    checklist: [
      'Run git clone https://github.com/apilbhandarimss/DB_Compresed.git && npm install, then start locally with npm run dev.',
      'Generate a fresh AES-256-GCM key with: npm run key:generate',
      'Encrypt your question JSON ({ id, chapter_no, chapter, question, options }) with: npm run encrypt:bank -- --input ./my-bank.json --out ./dist-bank --version 2026.12.16',
      'Or do everything in the browser: open Git Database -> Extract / Encrypt (.env) to encrypt & verify any JSON file.',
    ],
    codeSnippet: {
      label: 'Local CLI Quickstart',
      code: `git clone https://github.com/apilbhandarimss/DB_Compresed.git
cd DB_Compresed
npm install
npm run key:generate
# Put BANK_MASTER_KEY_B64 in .env, then encrypt your JSON:
npm run encrypt:bank -- --input ./questions.json --out ./dist-bank --version 2026.12.16
npm run dev`,
    },
    tip: 'Never commit plaintext JSON or .env secrets to a public repo—only push dist-bank/bank.enc and dist-bank/manifest.json.',
    actionLabel: 'Open Git Database',
    targetSection: 'gitdb',
    icon: Terminal,
  },
  {
    id: 'deploy-vercel',
    title: '2. Push to GitHub & Deploy to Vercel',
    summary:
      'Push your repo (including dist-bank/bank.enc + manifest.json) to GitHub, then deploy this project to Vercel with your own server environment variables.',
    checklist: [
      'Push your code + dist-bank/ to GitHub so raw.githubusercontent.com or jsDelivr serves bank.enc directly.',
      'For the Passphrase REST API / external-app SDK, import the repo into Vercel and set BANK_MASTER_KEY_B64, ACCESS_PASSPHRASE_HASHES, SESSION_SIGNING_SECRET, and GITHUB_BANK_URL.',
      'Set ALLOWED_ORIGINS to the domain(s) of your other apps (e.g. https://my-quiz.vercel.app,http://localhost:5173) so CORS allows them.',
      'In the Git Database browser UI, VaultBank never autofetches or exposes the Vercel master key — opening any .enc file inspects its manifest.json and asks you for the file Master Key.',
    ],
    codeSnippet: {
      label: 'Required Vercel Environment Variables',
      code: `BANK_MASTER_KEY_B64=<your-base64-key>
GITHUB_BANK_URL=https://raw.githubusercontent.com/YOU/YOUR_REPO/main/dist-bank
SESSION_SIGNING_SECRET=<random-hex-secret>
ACCESS_PASSPHRASE_HASHES=<scrypt-hash-from-key:generate>
ADMIN_API_SECRET=<random-admin-secret>
ALLOWED_ORIGINS=https://your-other-app.vercel.app,http://localhost:5173
GITHUB_WRITE_TOKEN=<optional-github-pat-for-api-edits>`,
    },
    tip: 'Even when BANK_MASTER_KEY_B64 is present on Vercel, nobody can view encrypted files from the browser without knowing each file’s Master Key (or a configured ACCESS_PASSPHRASE_HASHES secret).',
    actionLabel: 'Check Cache & Source',
    targetSection: 'cache',
    icon: Rocket,
  },
  {
    id: 'connect-other-apps',
    title: '3. Let Your Other Apps Use This Database',
    summary:
      'Once deployed on Vercel, connect any other frontend or backend app in two ways: the zero-bandwidth Client SDK or the Passphrase REST API.',
    checklist: [
      'Method A (Frontend Apps — Recommended): Copy src/sdk/vaultbankClient.ts into your other app. Make sure that app URL is listed in ALLOWED_ORIGINS on Vercel.',
      'Call db.authenticate(userId, passphrase) -> db.unlockDatabase() -> db.query({ subject, chapter, search }). Your other app downloads bank.enc once from GitHub and queries locally.',
      'Method B (REST API for Scripts / Backends / Admin): Call GET/POST /api/bank/questions, /api/bank/add, /api/bank/update, or /api/bank/delete with header X-Vault-Passphrase.',
      'Note: On Session & Revocation, "Target Session ID" comes from the UUID shown in the left "42-Hour Session" box (or returned by POST /api/access/request).',
    ],
    codeSnippet: {
      label: 'Use in Another App (Browser SDK or REST)',
      code: `// Browser SDK (src/sdk/vaultbankClient.ts):
const db = createVaultBankClient({
  apiBaseUrl: 'https://your-vaultbank.vercel.app',
  githubDatabaseUrl: 'https://cdn.jsdelivr.net/gh/YOU/REPO@main/dist-bank',
});
await db.authenticate('app-client', 'your-passphrase');
await db.unlockDatabase();
const { items } = db.query({ chapter: 'Sets and logic', limit: 25 });

// Or REST API from any backend/script:
// GET https://your-vaultbank.vercel.app/api/bank/questions?search=Sets
// Header: X-Vault-Passphrase: your-passphrase`,
    },
    tip: 'Your Vercel instance only handles tiny <1 KB auth/ECDH key-wrap calls while GitHub/CDN serves the heavy bank.enc file directly.',
    actionLabel: 'Open API Pipeline',
    targetSection: 'pipeline',
    icon: Code2,
  },
  {
    id: 'browse-edit',
    title: '4. Auto-Detect Tables & Load Questions',
    summary:
      'Any JSON, CSV, or decrypted .enc file in Git Database auto-detects its fields into a table. Encrypted files check manifest.json and always prompt for that file’s Master Key.',
    checklist: [
      'Select Encrypted File (.enc), any repo/local .enc file, or any .json/.csv table in Git Database.',
      'Click Load manifest.json to inspect the target bankVersion and SHA-256 fingerprint, then enter that file’s Master Key to decrypt.',
      'VaultBank automatically scans decrypted fields and renders an editable, sortable, paginated Auto-Detected Data Table.',
      'If your data matches { id, chapter_no, chapter, question, options }, a "Question Format Detected — Load Questions" option appears automatically.',
    ],
    tip: 'Even 40 MB+ .enc files decrypt in a Web Worker or browser memory without loading raw text into a textarea.',
    actionLabel: 'Go to Git Database',
    targetSection: 'gitdb',
    icon: Edit3,
  },
  {
    id: 'verify-save',
    title: '5. Re-Encrypt, Verify & Push',
    summary:
      'Before any edit is committed or downloaded, VaultBank compresses with gzip, encrypts with AES-256-GCM, and runs a full round-trip decrypt check.',
    checklist: [
      'Click "Re-Encrypt & Save" in the Question Bank toolbar (or Step 3 inside Git Database .enc editor).',
      'Enter your BANK_MASTER_KEY_B64 and click "Encrypt & Verify Decrypt (AES-256-GCM)".',
      'Once SHA-256 + AAD + decrypt verification passes, commit directly to GitHub or download bank.enc + manifest.json to push with git.',
    ],
    tip: 'Large encrypted banks (6 MB+) automatically upload in 1.8 MB Git blob chunks when pushing from the website, so serverless request limits never block you.',
    actionLabel: 'Inspect Session & Revocation',
    targetSection: 'security',
    icon: ShieldCheck,
  },
];

interface WalkthroughModalProps {
  onNavigate?: (section: WalkthroughTargetSection) => void;
  onClose: () => void;
}

export function WalkthroughModal({ onNavigate, onClose }: WalkthroughModalProps) {
  const [stepIndex, setStepIndex] = useState(0);
  const [copiedCode, setCopiedCode] = useState(false);

  const activeStep = STEPS[Math.min(stepIndex, STEPS.length - 1)];
  const StepIcon = activeStep.icon;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="walkthrough-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
    >
      <div className="db-window flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden">
        {/* Classic 90's Titlebar */}
        <div className="db-titlebar flex items-center justify-between gap-3 px-3 py-1.5">
          <div className="flex items-center gap-2 min-w-0">
            <BookOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
            <h2 id="walkthrough-title" className="truncate text-xs font-bold tracking-wide">
              VaultBank Self-Host &amp; Integration Wizard
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close walkthrough"
            className="db-btn flex h-5 w-5 items-center justify-center p-0 text-black"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        {/* Subtitle Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#808080] bg-[#D4D0C8] px-4 py-2 text-xs">
          <div className="flex items-center gap-2 text-black">
            <Database className="h-3.5 w-3.5 text-[#000080]" aria-hidden="true" />
            <span className="font-semibold">
              Clone &rarr; Generate Your Keys &rarr; Deploy on Vercel &rarr; Connect Your Other Apps
            </span>
          </div>
          <span className="font-mono text-[11px] text-[#404040] tabular-nums">
            Step {stepIndex + 1} / {STEPS.length}
          </span>
        </div>

        {/* Two-Column Body */}
        <div className="grid min-h-0 flex-1 overflow-y-auto md:grid-cols-[240px_minmax(0,1fr)]">
          {/* Left Step Index */}
          <nav
            aria-label="Setup steps"
            className="border-b border-[#808080] bg-[#C6C2B8] p-3 md:border-b-0 md:border-r"
          >
            <div className="mb-2 px-1 text-[11px] font-bold uppercase tracking-wider text-[#333333]">
              Wizard Index
            </div>
            <div className="space-y-1">
              {STEPS.map((s, idx) => {
                const isActive = idx === stepIndex;
                const isDone = idx < stepIndex;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      setStepIndex(idx);
                      setCopiedCode(false);
                    }}
                    className={`flex w-full items-center gap-2 px-2.5 py-2 text-left text-xs ${
                      isActive
                        ? 'bg-[#000080] font-bold text-white border border-dotted border-white'
                        : 'db-btn font-medium text-black'
                    }`}
                  >
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center border font-mono text-[10px] tabular-nums ${
                        isActive
                          ? 'border-white bg-white text-[#000080] font-bold'
                          : isDone
                            ? 'border-[#000080] bg-[#DCE8FA] text-[#000080] font-bold'
                            : 'border-[#808080] bg-white text-black'
                      }`}
                    >
                      {isDone ? 'OK' : idx + 1}
                    </span>
                    <span className="truncate">{s.title.replace(/^\d+\.\s*/, '')}</span>
                  </button>
                );
              })}
            </div>
          </nav>

          {/* Right Step Content */}
          <div className="flex flex-col justify-between bg-[#D4D0C8] p-5">
            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <div className="db-panel flex h-9 w-9 shrink-0 items-center justify-center text-[#000080]">
                  <StepIcon className="h-4 w-4" aria-hidden="true" />
                </div>
                <div>
                  <div className="font-mono text-[11px] font-bold text-[#000080] tabular-nums">
                    STEP {stepIndex + 1} OF {STEPS.length}
                  </div>
                  <h3 className="text-base font-bold text-black">{activeStep.title}</h3>
                </div>
              </div>

              <p className="text-xs leading-relaxed text-[#111111]">{activeStep.summary}</p>

              <div className="db-sunken p-3.5 space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[#000080]">
                  Checklist
                </div>
                <ul className="space-y-2">
                  {activeStep.checklist.map((item, i) => (
                    <li key={i} className="flex items-start gap-2 text-xs leading-relaxed text-black">
                      <CheckCircle2
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#000080]"
                        aria-hidden="true"
                      />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {activeStep.codeSnippet && (
                <div className="db-group p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-black">
                      {activeStep.codeSnippet.label}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(activeStep.codeSnippet!.code);
                        setCopiedCode(true);
                        window.setTimeout(() => setCopiedCode(false), 1800);
                      }}
                      className="db-btn inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium"
                    >
                      {copiedCode ? (
                        <>
                          <Check className="h-3 w-3 text-[#000080]" aria-hidden="true" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" aria-hidden="true" />
                          Copy
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="db-sunken max-h-40 overflow-auto bg-white p-2.5 font-mono text-[11px] leading-relaxed text-black">
                    {activeStep.codeSnippet.code}
                  </pre>
                </div>
              )}

              <div className="db-sunken bg-white px-3 py-2 text-xs leading-relaxed text-black">
                <strong>Note:</strong> {activeStep.tip}
              </div>
            </div>

            {/* Footer Controls */}
            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[#808080] pt-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={stepIndex === 0}
                  onClick={() => {
                    setStepIndex((i) => Math.max(0, i - 1));
                    setCopiedCode(false);
                  }}
                  className="db-btn inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold"
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  &lt; Back
                </button>
                {stepIndex < STEPS.length - 1 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setStepIndex((i) => Math.min(STEPS.length - 1, i + 1));
                      setCopiedCode(false);
                    }}
                    className="db-btn-primary inline-flex items-center gap-1 px-4 py-1.5 text-xs font-semibold"
                  >
                    Next &gt;
                    <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onClose}
                    className="db-btn-primary inline-flex items-center gap-1 px-4 py-1.5 text-xs font-semibold"
                  >
                    Finish
                  </button>
                )}
              </div>

              {activeStep.actionLabel && activeStep.targetSection && onNavigate && (
                <button
                  type="button"
                  onClick={() => {
                    onNavigate(activeStep.targetSection!);
                    onClose();
                  }}
                  className="db-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#000080]"
                >
                  {activeStep.actionLabel}
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
