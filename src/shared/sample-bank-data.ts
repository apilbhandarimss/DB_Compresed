import type { QuestionRecord } from './types.ts';

export type NestedQuestionBankPayload = Record<string, Record<string, Array<Partial<QuestionRecord> & Record<string, unknown>>>>;

/**
 * Representative nested question bank matching the user's real Python pipeline schema:
 * { [exam]: { [subject]: [ { id, chapter_no, chapter, question, options, ... } ] } }
 */
export const SAMPLE_QUESTION_BANK_PAYLOAD: NestedQuestionBankPayload = {
  ioe: {
    mathematics: [
      {
        id: '59227ad00581',
        chapter_no: '1.1',
        chapter: 'Sets and logic',
        question: 'If $A = \\{1, 2, 3, 4, 5\\}$ and $B = \\{4, 5, 6, 7\\}$, then $A - B$ is',
        options: [
          '$\\{6, 7\\}$',
          '$\\{4, 5\\}$',
          '$\\{1, 2, 3\\}$',
          '$\\{1, 2, 3, 6, 7\\}$',
        ],
        answer: '$\\{1, 2, 3\\}$',
        solution: '$A - B$ contains elements in $A$ that are not in $B$: $\\{1, 2, 3\\}$.',
        difficulty: 'easy',
        language: 'English',
      },
      {
        id: '882a10f9c210',
        chapter_no: '3.2',
        chapter: 'Definite Integration',
        question: 'Evaluate $I = \\int_0^{\\pi/2} \\frac{\\sin^2 x}{\\sin x + \\cos x} dx$.',
        options: [
          '$\\frac{1}{\\sqrt{2}} \\ln(\\sqrt{2} + 1)$',
          '$\\frac{1}{2} \\ln(\\sqrt{2} + 1)$',
          '$\\frac{\\pi}{4\\sqrt{2}}$',
          '$\\ln(\\sqrt{2} + 1)$',
        ],
        answer: '$\\frac{1}{\\sqrt{2}} \\ln(\\sqrt{2} + 1)$',
        solution: 'Applying King’s property $f(a+b-x)$ gives $I = \\frac{1}{\\sqrt{2}} \\ln(\\sqrt{2} + 1)$.',
        difficulty: 'hard',
        language: 'English',
      },
    ],
    physics: [
      {
        id: '1042f8b0a112',
        chapter_no: '4.3',
        chapter: 'Wave Optics & Interference',
        question:
          'In Young’s double-slit experiment with $d = 0.4\\text{ mm}$, $D = 1.2\\text{ m}$, and $\\lambda = 600\\text{ nm}$, what is the fringe width?',
        options: ['1.2 mm', '1.8 mm', '2.4 mm', '0.9 mm'],
        answer: '1.8 mm',
        solution: '$\\beta = \\frac{\\lambda D}{d} = \\frac{600 \\times 10^{-9} \\times 1.2}{0.4 \\times 10^{-3}} = 1.8\\text{ mm}$.',
        difficulty: 'medium',
        language: 'English',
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
        id: '1185c301d990',
        chapter_no: '6.1',
        chapter: 'Current Electricity',
        question:
          'Two resistors of $6\\ \\Omega$ and $3\\ \\Omega$ are connected in parallel across a $12\\text{ V}$ ideal battery. Find total current.',
        options: ['6 A', '4 A', '2 A', '9 A'],
        answer: '6 A',
        solution: '$R_{eq} = \\frac{6 \\times 3}{6 + 3} = 2\\ \\Omega$, so $I = \\frac{12}{2} = 6\\text{ A}$.',
        difficulty: 'medium',
        language: 'English',
      },
    ],
    chemistry: [
      {
        id: '2019ab77e401',
        chapter_no: '2.4',
        chapter: 'Chemical Thermodynamics',
        question:
          'For an ideal gas expanding isothermally and reversibly at $300\\text{ K}$ from $2.0\\text{ L}$ to $8.0\\text{ L}$ ($n = 2\\text{ mol}$), find $\\Delta G$.',
        options: ['-6.92 kJ', '+6.92 kJ', '-3.46 kJ', '0 kJ'],
        answer: '-6.92 kJ',
        solution: '$\\Delta G = nRT \\ln(V_1/V_2) = 2 \\times 8.314 \\times 300 \\times \\ln(2/8) \\approx -6.92\\text{ kJ}$.',
        difficulty: 'hard',
        language: 'English',
      },
    ],
  },
  cee: {
    biology: [
      {
        id: '4012fe98a771',
        chapter_no: '5.1',
        chapter: 'Photosynthesis in Higher Plants',
        question:
          'In $C_4$ plants such as maize and sugarcane, where does primary $CO_2$ fixation by PEP carboxylase take place?',
        options: [
          'Mesophyll cell cytoplasm',
          'Bundle sheath chloroplast stroma',
          'Guard cell vacuole',
          'Thylakoid lumen',
        ],
        answer: 'Mesophyll cell cytoplasm',
        solution: 'PEP carboxylase operates in mesophyll cell cytoplasm to form oxaloacetate.',
        difficulty: 'easy',
        language: 'English',
      },
    ],
    chemistry: [
      {
        id: '2204dc11b023',
        chapter_no: '7.2',
        chapter: 'Aldehydes and Ketones',
        question: 'Which reagent distinguishes propanal from propanone via a silver mirror?',
        options: [
          'Tollens’ reagent ($[Ag(NH_3)_2]^+$)',
          '2,4-Dinitrophenylhydrazine',
          'Lucas reagent',
          'Grignard reagent',
        ],
        answer: 'Tollens’ reagent ($[Ag(NH_3)_2]^+$)',
        solution: 'Aldehydes reduce Tollens’ reagent to metallic silver; ketones do not.',
        difficulty: 'medium',
        language: 'English',
      },
    ],
  },
};
