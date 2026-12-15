import type { QuestionRecord } from './types.ts';

/**
 * Representative sample questions matching the Python pipeline schema
 * (used for local preview simulation and pipeline verification tests).
 */
export const SAMPLE_QUESTION_BANK: QuestionRecord[] = [
  {
    id: 'PHY-OPT-1042',
    subject: 'Physics',
    chapter: 'Wave Optics & Interference',
    difficulty: 'medium',
    language: 'English',
    question:
      'In a Young’s double-slit experiment, the slit separation is 0.4 mm and the screen is placed 1.2 m away. If monochromatic light of wavelength 600 nm illuminates the slits, what is the fringe width on the screen?',
    options: ['1.2 mm', '1.8 mm', '2.4 mm', '0.9 mm'],
    answer: '1.8 mm',
    solution:
      'Fringe width β = (λ · D) / d = (600 × 10⁻⁹ m × 1.2 m) / (0.4 × 10⁻³ m) = 1.8 × 10⁻³ m = 1.8 mm.',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 150" fill="none">
      <rect width="420" height="150" rx="8" fill="#F8FAFC"/>
      <line x1="70" y1="20" x2="70" y2="55" stroke="#0F172A" stroke-width="3"/>
      <line x1="70" y1="68" x2="70" y2="82" stroke="#0F172A" stroke-width="3"/>
      <line x1="70" y1="95" x2="70" y2="130" stroke="#0F172A" stroke-width="3"/>
      <line x1="350" y1="18" x2="350" y2="132" stroke="#334155" stroke-width="2"/>
      <line x1="70" y1="61" x2="350" y2="45" stroke="#0284C7" stroke-width="1.5" stroke-dasharray="4 3"/>
      <line x1="70" y1="89" x2="350" y2="45" stroke="#0284C7" stroke-width="1.5"/>
      <circle cx="350" cy="45" r="4" fill="#0284C7"/>
      <text x="20" y="78" fill="#475569" font-size="11" font-family="sans-serif">d = 0.4 mm</text>
      <text x="190" y="138" fill="#475569" font-size="11" font-family="sans-serif">D = 1.2 m</text>
      <text x="358" y="49" fill="#0369A1" font-size="11" font-family="sans-serif">P</text>
    </svg>`,
  },
  {
    id: 'CHEM-THERM-2019',
    subject: 'Chemistry',
    chapter: 'Chemical Thermodynamics',
    difficulty: 'hard',
    language: 'English',
    question:
      'For an ideal gas expanding isothermally and reversibly at 300 K from 2.0 L to 8.0 L (n = 2 mol, R = 8.314 J·mol⁻¹·K⁻¹), what is the change in Gibbs free energy (ΔG)?',
    options: ['-6.92 kJ', '+6.92 kJ', '-3.46 kJ', '0 kJ'],
    answer: '-6.92 kJ',
    solution:
      'For an isothermal ideal gas expansion, ΔG = nRT ln(P₂/P₁) = nRT ln(V₁/V₂) = 2 × 8.314 × 300 × ln(2/8) = -4988.4 × 1.3863 ≈ -6915 J ≈ -6.92 kJ.',
  },
  {
    id: 'MATH-CALC-3088',
    subject: 'Mathematics',
    chapter: 'Definite Integration',
    difficulty: 'hard',
    language: 'English',
    question:
      'Evaluate the definite integral I = ∫₀^(π/2) [sin²(x) / (sin(x) + cos(x))] dx.',
    options: ['(1 / √2) ln(√2 + 1)', '(1 / 2) ln(√2 + 1)', 'π / (4√2)', 'ln(√2 + 1)'],
    answer: '(1 / √2) ln(√2 + 1)',
    solution:
      'Using King’s property f(a+b-x): 2I = ∫₀^(π/2) [(sin²x + cos²x) / (sin x + cos x)] dx = ∫₀^(π/2) 1 / [√2 sin(x + π/4)] dx = (1/√2) ln(√2 + 1). Wait: check factor of 2! 2I = (1/√2) [ln|csc(u)-cot(u)|] from π/4 to 3π/4 = (2/√2) ln(√2 + 1), hence I = (1/√2) ln(√2 + 1).',
  },
  {
    id: 'BIO-CELL-4012',
    subject: 'Biology',
    chapter: 'Photosynthesis in Higher Plants',
    difficulty: 'easy',
    language: 'English',
    question:
      'In C4 plants such as maize and sugarcane, where does the primary fixation of atmospheric CO₂ by PEP carboxylase take place?',
    options: [
      'Mesophyll cell cytoplasm',
      'Bundle sheath chloroplast stroma',
      'Guard cell vacuole',
      'Thylakoid lumen',
    ],
    answer: 'Mesophyll cell cytoplasm',
    solution:
      'PEP carboxylase (PEPcase) resides in the cytoplasm of mesophyll cells, fixing HCO₃⁻ into oxaloacetate (OAA), which is then converted to malate and transported to bundle sheath cells.',
  },
  {
    id: 'PHY-ELEC-1185',
    subject: 'Physics',
    chapter: 'Current Electricity',
    difficulty: 'medium',
    language: 'English',
    question:
      'Two resistors of 6 Ω and 3 Ω are connected in parallel across a 12 V ideal battery. What total current is drawn from the battery?',
    options: ['6 A', '4 A', '2 A', '9 A'],
    answer: '6 A',
    solution:
      'Equivalent resistance R_eq = (6 × 3) / (6 + 3) = 2 Ω. By Ohm’s law, I = V / R_eq = 12 V / 2 Ω = 6 A.',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 130" fill="none">
      <rect width="360" height="130" rx="8" fill="#F8FAFC"/>
      <rect x="130" y="22" width="100" height="24" rx="4" stroke="#0F172A" stroke-width="2" fill="#FFFFFF"/>
      <text x="168" y="38" fill="#0F172A" font-size="12" font-family="sans-serif">6 Ω</text>
      <rect x="130" y="76" width="100" height="24" rx="4" stroke="#0F172A" stroke-width="2" fill="#FFFFFF"/>
      <text x="168" y="92" fill="#0F172A" font-size="12" font-family="sans-serif">3 Ω</text>
      <path d="M80 61 H105 V34 H130 M105 61 V88 H130 M230 34 H255 V88 H230 M255 61 H290" stroke="#334155" stroke-width="2"/>
      <text x="42" y="65" fill="#0284C7" font-size="12" font-weight="bold" font-family="sans-serif">12 V</text>
    </svg>`,
  },
  {
    id: 'CHEM-ORG-2204',
    subject: 'Chemistry',
    chapter: 'Aldehydes, Ketones and Carboxylic Acids',
    difficulty: 'medium',
    language: 'English',
    question:
      'Which reagent cleanly distinguishes propanal (CH₃CH₂CHO) from propanone (CH₃COCH₃) by forming a silver mirror?',
    options: [
      'Tollens’ reagent ([Ag(NH₃)₂]⁺)',
      '2,4-Dinitrophenylhydrazine',
      'Lucas reagent (ZnCl₂ / HCl)',
      'Grignard reagent (CH₃MgBr)',
    ],
    answer: 'Tollens’ reagent ([Ag(NH₃)₂]⁺)',
    solution:
      'Aldehydes like propanal reduce ammoniacal silver nitrate (Tollens’ reagent) to metallic silver, whereas ketones like propanone do not react under mild conditions.',
  },
  {
    id: 'MATH-PROB-3310',
    subject: 'Mathematics',
    chapter: 'Probability & Bayes Theorem',
    difficulty: 'easy',
    language: 'English',
    question:
      'A fair die is rolled twice. What is the probability that the sum of the two outcomes equals 8?',
    options: ['5 / 36', '1 / 6', '1 / 9', '7 / 36'],
    answer: '5 / 36',
    solution:
      'Favorable ordered pairs summing to 8 are (2,6), (3,5), (4,4), (5,3), (6,2) — 5 outcomes out of 36 equally likely outcomes.',
  },
  {
    id: 'CS-CRYPTO-5001',
    subject: 'Computer Science',
    chapter: 'Applied Cryptography',
    difficulty: 'hard',
    language: 'English',
    question:
      'Why must a 96-bit nonce (IV) never be reused with the same key in AES-256-GCM?',
    options: [
      'Nonce reuse leaks the XOR of plaintexts and allows forgery of the GHASH authentication key',
      'Nonce reuse doubles the ciphertext size',
      'AES-GCM rejects duplicate nonces inside the cipher block hardware',
      'Nonce reuse converts GCM into ECB mode automatically',
    ],
    answer: 'Nonce reuse leaks the XOR of plaintexts and allows forgery of the GHASH authentication key',
    solution:
      'Because GCM encrypts via CTR mode, reusing (key, IV) produces identical keystream blocks (C₁ ⊕ C₂ = P₁ ⊕ P₂) and leaks the secret GHASH key H via polynomial solving over GF(2¹²⁸).',
  },
  {
    id: 'PHY-MECH-1091',
    subject: 'Physics',
    chapter: 'Rotational Dynamics',
    difficulty: 'hard',
    language: 'Hindi',
    question:
      'एक समान ठोस गोले (द्रव्यमान M, त्रिज्या R) का उसके व्यास के परितः जड़त्व आघूर्ण (Moment of Inertia) क्या होता है?',
    options: ['(2/5) MR²', '(2/3) MR²', '(1/2) MR²', '(7/5) MR²'],
    answer: '(2/5) MR²',
    solution:
      'एक ठोस गोले का अपने केंद्र से गुजरने वाले व्यास के सापेक्ष जड़त्व आघूर्ण I = (2/5) MR² होता है, जबकि खोखले गोले के लिए यह (2/3) MR² होता है।',
  },
  {
    id: 'BIO-GEN-4118',
    subject: 'Biology',
    chapter: 'Molecular Basis of Inheritance',
    difficulty: 'medium',
    language: 'English',
    question:
      'During lagging-strand DNA replication in prokaryotes, which enzyme removes RNA primers and fills the gaps with DNA nucleotides?',
    options: [
      'DNA Polymerase I',
      'DNA Polymerase III',
      'DNA Helicase',
      'Topoisomerase II (DNA Gyrase)',
    ],
    answer: 'DNA Polymerase I',
    solution:
      'DNA Polymerase I uses its 5′→3′ exonuclease activity to excise RNA primers and its 5′→3′ polymerase activity to synthesize replacement DNA before DNA ligase seals the nick.',
  },
];
