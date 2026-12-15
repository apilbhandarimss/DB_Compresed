import { Fragment } from 'react';

interface MathTextProps {
  text: string;
}

const LATEX_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\\\{/g, '{'],
  [/\\\}/g, '}'],
  [/\\times/g, '×'],
  [/\\cdot/g, '·'],
  [/\\div/g, '÷'],
  [/\\pm/g, '±'],
  [/\\approx/g, '≈'],
  [/\\neq/g, '≠'],
  [/\\leq/g, '≤'],
  [/\\geq/g, '≥'],
  [/\\rightarrow/g, '→'],
  [/\\to/g, '→'],
  [/\\infty/g, '∞'],
  [/\\cup/g, '∪'],
  [/\\cap/g, '∩'],
  [/\\in/g, '∈'],
  [/\\notin/g, '∉'],
  [/\\subset/g, '⊂'],
  [/\\subseteq/g, '⊆'],
  [/\\emptyset/g, '∅'],
  [/\\alpha/g, 'α'],
  [/\\beta/g, 'β'],
  [/\\gamma/g, 'γ'],
  [/\\delta/g, 'δ'],
  [/\\Delta/g, 'Δ'],
  [/\\theta/g, 'θ'],
  [/\\lambda/g, 'λ'],
  [/\\mu/g, 'μ'],
  [/\\pi/g, 'π'],
  [/\\sigma/g, 'σ'],
  [/\\Omega/g, 'Ω'],
  [/\\omega/g, 'ω'],
  [/\\int/g, '∫'],
  [/\\sum/g, '∑'],
  [/\\sqrt\{([^}]+)\}/g, '√($1)'],
  [/\\frac\{([^}]+)\}\{([^}]+)\}/g, '($1)/($2)'],
  [/\\text\{([^}]+)\}/g, '$1'],
  [/\\ln/g, 'ln'],
  [/\\sin/g, 'sin'],
  [/\\cos/g, 'cos'],
  [/\\tan/g, 'tan'],
  [/\\ /g, ' '],
  [/\^2\b/g, '²'],
  [/\^3\b/g, '³'],
  [/\^\{([^}]+)\}/g, '^($1)'],
  [/_\{([^}]+)\}/g, '_($1)'],
];

function formatMathSegment(raw: string): string {
  let out = raw;
  for (const [pattern, replacement] of LATEX_REPLACEMENTS) {
    out = out.replace(pattern, replacement);
  }
  return out.trim();
}

/**
 * Safely renders prose containing inline $...$ or display $$...$$ LaTeX math
 * as pure React nodes (never raw HTML injection).
 */
export function MathText({ text }: MathTextProps) {
  if (!text.includes('$')) {
    return <>{text}</>;
  }

  const tokens = text.split(/(\$\$[^$]+\$\$|\$[^$]+\$)/g);

  return (
    <>
      {tokens.map((token, idx) => {
        if (token.startsWith('$$') && token.endsWith('$$') && token.length > 4) {
          return (
            <span
              key={idx}
              className="my-1 block font-serif italic text-slate-900"
            >
              {formatMathSegment(token.slice(2, -2))}
            </span>
          );
        }
        if (token.startsWith('$') && token.endsWith('$') && token.length > 2) {
          return (
            <span
              key={idx}
              className="font-serif italic text-slate-900"
            >
              {formatMathSegment(token.slice(1, -1))}
            </span>
          );
        }
        return <Fragment key={idx}>{token}</Fragment>;
      })}
    </>
  );
}
