/**
 * Lumina Translate — Pure TypeScript Word OMML (<m:oMath> / <m:oMathPara>) -> LaTeX Converter
 * Zero external dependencies; runs identically in Browser, Node/Vitest, and Chrome Extension.
 * Supports fractions, superscripts/subscripts, radicals, n-ary operators, delimiters, matrices,
 * equation arrays, accents, bars, functions, limits, and common Unicode math symbols with
 * graceful plain-text fallback.
 */

const UNICODE_MATH_MAP: Record<string, string> = {
  // Greek lowercase
  α: '\\alpha',
  β: '\\beta',
  γ: '\\gamma',
  δ: '\\delta',
  ε: '\\varepsilon',
  ϵ: '\\epsilon',
  ζ: '\\zeta',
  η: '\\eta',
  θ: '\\theta',
  ϑ: '\\vartheta',
  ι: '\\iota',
  κ: '\\kappa',
  λ: '\\lambda',
  μ: '\\mu',
  ν: '\\nu',
  ξ: '\\xi',
  π: '\\pi',
  ϖ: '\\varpi',
  ρ: '\\rho',
  ϱ: '\\varrho',
  σ: '\\sigma',
  ς: '\\varsigma',
  τ: '\\tau',
  υ: '\\upsilon',
  φ: '\\varphi',
  ϕ: '\\phi',
  χ: '\\chi',
  ψ: '\\psi',
  ω: '\\omega',
  // Greek uppercase
  Γ: '\\Gamma',
  Δ: '\\Delta',
  Θ: '\\Theta',
  Λ: '\\Lambda',
  Ξ: '\\Xi',
  Π: '\\Pi',
  Σ: '\\Sigma',
  Υ: '\\Upsilon',
  Φ: '\\Phi',
  Ψ: '\\Psi',
  Ω: '\\Omega',
  // Common operators & relations
  '±': '\\pm',
  '∓': '\\mp',
  '×': '\\times',
  '÷': '\\div',
  '·': '\\cdot',
  '∙': '\\cdot',
  '∘': '\\circ',
  '∗': '*',
  '−': '-',
  '–': '-',
  '≤': '\\le',
  '≥': '\\ge',
  '≠': '\\ne',
  '≈': '\\approx',
  '≡': '\\equiv',
  '∼': '\\sim',
  '≃': '\\simeq',
  '≅': '\\cong',
  '∝': '\\propto',
  '∞': '\\infty',
  '∂': '\\partial',
  '∇': '\\nabla',
  '∈': '\\in',
  '∉': '\\notin',
  '∋': '\\ni',
  '⊂': '\\subset',
  '⊃': '\\supset',
  '⊆': '\\subseteq',
  '⊇': '\\supseteq',
  '∪': '\\cup',
  '∩': '\\cap',
  '∅': '\\emptyset',
  '∀': '\\forall',
  '∃': '\\exists',
  '¬': '\\neg',
  '∧': '\\land',
  '∨': '\\lor',
  '→': '\\to',
  '←': '\\leftarrow',
  '↔': '\\leftrightarrow',
  '⇒': '\\Rightarrow',
  '⇐': '\\Leftarrow',
  '⇔': '\\Leftrightarrow',
  '↦': '\\mapsto',
  '…': '\\dots',
  '⋯': '\\cdots',
  '⋮': '\\vdots',
  '⋱': '\\ddots',
  '∑': '\\sum',
  '∏': '\\prod',
  '∫': '\\int',
  '∬': '\\iint',
  '∭': '\\iiint',
  '∮': '\\oint',
  '√': '\\sqrt',
  '°': '^\\circ',
  '′': "'",
  '″': "''",
  '⟨': '\\langle',
  '⟩': '\\rangle',
  '⌊': '\\lfloor',
  '⌋': '\\rfloor',
  '⌈': '\\lceil',
  '⌉': '\\rceil',
  '∥': '\\parallel',
  '⊥': '\\perp',
  '∠': '\\angle',
  'ℝ': '\\mathbb{R}',
  'ℤ': '\\mathbb{Z}',
  'ℕ': '\\mathbb{N}',
  'ℚ': '\\mathbb{Q}',
  'ℂ': '\\mathbb{C}',
};

const KNOWN_FUNCTIONS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc',
  'sinh', 'cosh', 'tanh', 'arcsin', 'arccos', 'arctan',
  'log', 'ln', 'exp', 'lim', 'limsup', 'liminf',
  'max', 'min', 'sup', 'inf', 'det', 'dim', 'ker', 'hom', 'arg', 'deg', 'gcd', 'Pr', 'mod',
]);

const NARY_CHR_MAP: Record<string, string> = {
  '∑': '\\sum',
  '∏': '\\prod',
  '∐': '\\coprod',
  '∫': '\\int',
  '∬': '\\iint',
  '∭': '\\iiint',
  '∮': '\\oint',
  '⋃': '\\bigcup',
  '⋂': '\\bigcap',
  '⋁': '\\bigvee',
  '⋀': '\\bigwedge',
  '⨁': '\\bigoplus',
  '⨂': '\\bigotimes',
};

const ACCENT_CHR_MAP: Record<string, string> = {
  '^': '\\hat',
  '\u0302': '\\hat',
  'ˆ': '\\hat',
  '~': '\\tilde',
  '\u0303': '\\tilde',
  '˜': '\\tilde',
  '¯': '\\bar',
  '\u0304': '\\bar',
  '\u0305': '\\overline',
  '→': '\\vec',
  '\u20d7': '\\vec',
  '\u0307': '\\dot',
  '˙': '\\dot',
  '\u0308': '\\ddot',
  '¨': '\\ddot',
  '\u030c': '\\check',
  'ˇ': '\\check',
  '\u0306': '\\breve',
};

function directChildrenByLocal(el: Element, localName: string): Element[] {
  const out: Element[] = [];
  for (let i = 0; i < el.childNodes.length; i++) {
    const c = el.childNodes[i];
    if (c.nodeType === 1 && (c as Element).localName === localName) {
      out.push(c as Element);
    }
  }
  return out;
}

function firstDirectChild(el: Element, localName: string): Element | null {
  for (let i = 0; i < el.childNodes.length; i++) {
    const c = el.childNodes[i];
    if (c.nodeType === 1 && (c as Element).localName === localName) {
      return c as Element;
    }
  }
  return null;
}

function getOmmlVal(propEl: Element | null, childLocal: string): string {
  if (!propEl) return '';
  const child = firstDirectChild(propEl, childLocal);
  if (!child) return '';
  return (child.getAttribute('m:val') || child.getAttribute('val') || '').trim();
}

function mapMathTextToLatex(raw: string): string {
  let out = '';
  for (const ch of raw) {
    const mapped = UNICODE_MATH_MAP[ch];
    if (mapped) {
      if (out && /[a-zA-Z]$/.test(out) && mapped.startsWith('\\')) {
        out += ' ';
      }
      out += mapped;
      if (mapped.startsWith('\\') && !mapped.endsWith('}')) {
        out += ' ';
      }
    } else if (ch === '{' || ch === '}') {
      out += `\\${ch}`;
    } else if (ch === '%') {
      out += '\\%';
    } else if (ch === '&') {
      out += '\\&';
    } else if (ch === '#') {
      out += '\\#';
    } else {
      out += ch;
    }
  }
  return out;
}

function mapDelimiterChar(ch: string, side: 'left' | 'right'): string {
  const trimmed = (ch || '').trim();
  if (!trimmed) return side === 'left' ? '\\left(' : '\\right)';
  const map: Record<string, string> = {
    '(': '(',
    ')': ')',
    '[': '[',
    ']': ']',
    '{': '\\{',
    '}': '\\}',
    '|': '|',
    '‖': '\\|',
    '⟨': '\\langle',
    '⟩': '\\rangle',
    '⌊': '\\lfloor',
    '⌋': '\\rfloor',
    '⌈': '\\lceil',
    '⌉': '\\rceil',
  };
  const tok = map[trimmed] || trimmed;
  return side === 'left' ? `\\left${tok}` : `\\right${tok}`;
}

function needsBraces(expr: string): string {
  const t = expr.trim();
  if (!t) return '{}';
  if (t.length === 1 && /^[a-zA-Z0-9]$/.test(t)) return t;
  return `{${t}}`;
}

function convertChildren(node: Element): string {
  const parts: string[] = [];
  for (let i = 0; i < node.childNodes.length; i++) {
    const child = node.childNodes[i];
    if (child.nodeType !== 1) continue;
    const seg = convertElement(child as Element);
    if (seg) parts.push(seg);
  }
  return parts.join('');
}

function convertElement(el: Element): string {
  const local = el.localName;

  if (
    local === 'rPr' ||
    local === 'pPr' ||
    local === 'fPr' ||
    local === 'sSupPr' ||
    local === 'sSubPr' ||
    local === 'sSubSupPr' ||
    local === 'sPrePr' ||
    local === 'radPr' ||
    local === 'naryPr' ||
    local === 'dPr' ||
    local === 'mPr' ||
    local === 'accPr' ||
    local === 'barPr' ||
    local === 'funcPr' ||
    local === 'limLowPr' ||
    local === 'limUppPr' ||
    local === 'boxPr' ||
    local === 'borderBoxPr' ||
    local === 'groupChrPr' ||
    local === 'eqArrPr' ||
    local === 'oMathParaPr' ||
    local === 'ctrlPr'
  ) {
    return '';
  }

  if (local === 't') {
    return mapMathTextToLatex(el.textContent || '');
  }

  if (local === 'r') {
    const rPr = firstDirectChild(el, 'rPr');
    const isNormalText = getOmmlVal(rPr, 'nor') === '1' || getOmmlVal(rPr, 'nor') === 'on';
    const sty = getOmmlVal(rPr, 'sty');
    const rawParts: string[] = [];
    for (let i = 0; i < el.childNodes.length; i++) {
      const c = el.childNodes[i];
      if (c.nodeType === 1 && (c as Element).localName === 't') {
        rawParts.push(c.textContent || '');
      }
    }
    const rawText = rawParts.join('');
    if (!rawText) return '';
    if (isNormalText) {
      const safe = rawText.replace(/([{}%&#_])/g, '\\$1');
      return `\\text{${safe}}`;
    }
    const mapped = mapMathTextToLatex(rawText);
    if (sty === 'b' || sty === 'bi') {
      return `\\mathbf{${mapped.trim()}}`;
    }
    if (sty === 'p' && /^[A-Za-z\s]{2,}$/.test(rawText.trim())) {
      return `\\mathrm{${rawText.trim()}}`;
    }
    return mapped;
  }

  if (local === 'oMathPara') {
    const maths = directChildrenByLocal(el, 'oMath');
    if (maths.length === 0) return convertChildren(el);
    return maths.map((m) => convertElement(m)).filter(Boolean).join(' \\\\ ');
  }

  if (local === 'oMath' || local === 'e' || local === 'box' || local === 'borderBox') {
    return convertChildren(el);
  }

  if (local === 'f') {
    const fPr = firstDirectChild(el, 'fPr');
    const fType = getOmmlVal(fPr, 'type');
    const numEl = firstDirectChild(el, 'num');
    const denEl = firstDirectChild(el, 'den');
    const num = numEl ? convertChildren(numEl).trim() : '';
    const den = denEl ? convertChildren(denEl).trim() : '';
    if (fType === 'noBar') return `\\binom{${num}}{${den}}`;
    if (fType === 'lin') return `${num}/${den}`;
    return `\\frac{${num}}{${den}}`;
  }

  if (local === 'sSup') {
    const eEl = firstDirectChild(el, 'e');
    const supEl = firstDirectChild(el, 'sup');
    const base = eEl ? convertChildren(eEl).trim() : '';
    const sup = supEl ? convertChildren(supEl).trim() : '';
    return `${base}^${needsBraces(sup)}`;
  }

  if (local === 'sSub') {
    const eEl = firstDirectChild(el, 'e');
    const subEl = firstDirectChild(el, 'sub');
    const base = eEl ? convertChildren(eEl).trim() : '';
    const sub = subEl ? convertChildren(subEl).trim() : '';
    return `${base}_${needsBraces(sub)}`;
  }

  if (local === 'sSubSup') {
    const eEl = firstDirectChild(el, 'e');
    const subEl = firstDirectChild(el, 'sub');
    const supEl = firstDirectChild(el, 'sup');
    const base = eEl ? convertChildren(eEl).trim() : '';
    const sub = subEl ? convertChildren(subEl).trim() : '';
    const sup = supEl ? convertChildren(supEl).trim() : '';
    return `${base}_${needsBraces(sub)}^${needsBraces(sup)}`;
  }

  if (local === 'sPre') {
    const eEl = firstDirectChild(el, 'e');
    const subEl = firstDirectChild(el, 'sub');
    const supEl = firstDirectChild(el, 'sup');
    const base = eEl ? convertChildren(eEl).trim() : '';
    const sub = subEl ? convertChildren(subEl).trim() : '';
    const sup = supEl ? convertChildren(supEl).trim() : '';
    return `{}${sub ? `_${needsBraces(sub)}` : ''}${sup ? `^${needsBraces(sup)}` : ''}${base}`;
  }

  if (local === 'rad') {
    const radPr = firstDirectChild(el, 'radPr');
    const degHide = getOmmlVal(radPr, 'degHide') === '1' || getOmmlVal(radPr, 'degHide') === 'on';
    const degEl = firstDirectChild(el, 'deg');
    const eEl = firstDirectChild(el, 'e');
    const deg = !degHide && degEl ? convertChildren(degEl).trim() : '';
    const body = eEl ? convertChildren(eEl).trim() : '';
    return deg ? `\\sqrt[${deg}]{${body}}` : `\\sqrt{${body}}`;
  }

  if (local === 'nary') {
    const naryPr = firstDirectChild(el, 'naryPr');
    const chr = getOmmlVal(naryPr, 'chr') || '∫';
    const op = NARY_CHR_MAP[chr] || mapMathTextToLatex(chr).trim() || '\\int';
    const subEl = firstDirectChild(el, 'sub');
    const supEl = firstDirectChild(el, 'sup');
    const eEl = firstDirectChild(el, 'e');
    const sub = subEl ? convertChildren(subEl).trim() : '';
    const sup = supEl ? convertChildren(supEl).trim() : '';
    const body = eEl ? convertChildren(eEl).trim() : '';
    return `${op}${sub ? `_{${sub}}` : ''}${sup ? `^{${sup}}` : ''} ${body}`.trim();
  }

  if (local === 'd') {
    const dPr = firstDirectChild(el, 'dPr');
    const begChr = getOmmlVal(dPr, 'begChr') || '(';
    const endChr = getOmmlVal(dPr, 'endChr') || ')';
    const sepChr = getOmmlVal(dPr, 'sepChr') || ',';
    const elems = directChildrenByLocal(el, 'e').map((e) => convertChildren(e).trim());
    const inner = elems.join(`${sepChr} `);
    return `${mapDelimiterChar(begChr, 'left')} ${inner} ${mapDelimiterChar(endChr, 'right')}`;
  }

  if (local === 'm') {
    const rows = directChildrenByLocal(el, 'mr');
    if (rows.length === 0) return convertChildren(el);
    const rowStrings = rows.map((mr) =>
      directChildrenByLocal(mr, 'e')
        .map((cell) => convertChildren(cell).trim())
        .join(' & '),
    );
    return `\\begin{matrix} ${rowStrings.join(' \\\\ ')} \\end{matrix}`;
  }

  if (local === 'eqArr') {
    const rows = directChildrenByLocal(el, 'e').map((e) => convertChildren(e).trim()).filter(Boolean);
    if (rows.length <= 1) return rows[0] || '';
    return `\\begin{aligned} ${rows.join(' \\\\ ')} \\end{aligned}`;
  }

  if (local === 'func') {
    const fNameEl = firstDirectChild(el, 'fName');
    const eEl = firstDirectChild(el, 'e');
    const rawName = fNameEl ? (fNameEl.textContent || '').trim() : '';
    const arg = eEl ? convertChildren(eEl).trim() : '';
    if (!rawName) return arg;
    if (KNOWN_FUNCTIONS.has(rawName)) {
      return `\\${rawName} ${arg}`.trim();
    }
    return `\\operatorname{${rawName}} ${arg}`.trim();
  }

  if (local === 'limLow') {
    const eEl = firstDirectChild(el, 'e');
    const limEl = firstDirectChild(el, 'lim');
    const base = eEl ? convertChildren(eEl).trim() : '';
    const lim = limEl ? convertChildren(limEl).trim() : '';
    if (/^\\?(lim|max|min|sup|inf|sum|prod)\b/.test(base)) {
      const cmd = base.startsWith('\\') ? base : `\\${base}`;
      return `${cmd}_{${lim}}`;
    }
    return `\\underset{${lim}}{${base}}`;
  }

  if (local === 'limUpp') {
    const eEl = firstDirectChild(el, 'e');
    const limEl = firstDirectChild(el, 'lim');
    const base = eEl ? convertChildren(eEl).trim() : '';
    const lim = limEl ? convertChildren(limEl).trim() : '';
    return `\\overset{${lim}}{${base}}`;
  }

  if (local === 'acc') {
    const accPr = firstDirectChild(el, 'accPr');
    const chr = getOmmlVal(accPr, 'chr') || '^';
    const cmd = ACCENT_CHR_MAP[chr] || '\\hat';
    const eEl = firstDirectChild(el, 'e');
    const body = eEl ? convertChildren(eEl).trim() : '';
    return `${cmd}{${body}}`;
  }

  if (local === 'bar') {
    const barPr = firstDirectChild(el, 'barPr');
    const pos = getOmmlVal(barPr, 'pos');
    const eEl = firstDirectChild(el, 'e');
    const body = eEl ? convertChildren(eEl).trim() : '';
    return pos === 'bot' ? `\\underline{${body}}` : `\\overline{${body}}`;
  }

  if (local === 'groupChr') {
    const gcPr = firstDirectChild(el, 'groupChrPr');
    const chr = getOmmlVal(gcPr, 'chr');
    const pos = getOmmlVal(gcPr, 'pos');
    const eEl = firstDirectChild(el, 'e');
    const body = eEl ? convertChildren(eEl).trim() : '';
    if (chr === '⏟' || pos === 'bot') return `\\underbrace{${body}}`;
    if (chr === '⏞' || pos === 'top') return `\\overbrace{${body}}`;
    return body;
  }

  return convertChildren(el);
}

/**
 * Convert an OOXML `<m:oMath>` or `<m:oMathPara>` DOM Element into a clean KaTeX-compatible LaTeX string.
 * Falls back gracefully to plain text extraction if conversion fails.
 */
export function ommlNodeToLatex(node: Element | null | undefined): string {
  if (!node) return '';
  try {
    const latex = convertElement(node)
      .replace(/[ \t]+/g, ' ')
      .replace(/\s+([,.;:)])/g, '$1')
      .replace(/(\()\s+/g, '$1')
      .trim();
    if (latex) return latex;
  } catch {
    // Graceful fallback below
  }
  const fallback = (node.textContent || '').replace(/\s+/g, ' ').trim();
  return fallback;
}

/**
 * Convenience helper to parse an OMML XML snippet string into LaTeX.
 */
export function ommlXmlStringToLatex(xml: string): string {
  const src = String(xml || '').trim();
  if (!src) return '';
  try {
    const wrapped = src.includes('xmlns:m=')
      ? src
      : `<root xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${src}</root>`;
    const parser = new DOMParser();
    const doc = parser.parseFromString(wrapped, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) {
      return src.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    }
    const mathEl =
      doc.getElementsByTagNameNS('*', 'oMathPara')[0] ||
      doc.getElementsByTagNameNS('*', 'oMath')[0] ||
      doc.documentElement;
    return ommlNodeToLatex(mathEl);
  } catch {
    return src.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  }
}
