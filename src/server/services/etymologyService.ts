/**
 * Lumina Translate — Offline Morpheme Etymology Engine & Payload Sanitizer
 * Extracted from server.ts for clean modularity & direct unit testing.
 */

export interface WordMorphemePartPayload {
  part: string;
  kind: 'prefix' | 'root' | 'suffix';
  meaning: string;
}

export interface WordCognatePayload {
  word: string;
  gloss: string;
}

export interface WordEtymologyPayload {
  hasEtymology: boolean;
  summary: string;
  parts: WordMorphemePartPayload[];
  mnemonic: string;
  cognates: WordCognatePayload[];
  source?: 'ai' | 'local';
}

export function extractLookupEnglishWordServer(raw: string): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^[\s"'“”‘’()[\]{}<>,.;:!?—–·]+|[\s"'“”‘’()[\]{}<>,.;:!?—–·]+$/g, '');
  if (!cleaned || /\s/.test(cleaned)) return null;
  if (!/^[A-Za-z][A-Za-z'-]{1,34}$/.test(cleaned)) return null;
  return cleaned;
}

export function extractLookupEnglishPhraseServer(raw: string): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^[\s"'“”‘’()[\]{}<>,.;:!?—–·]+|[\s"'“”‘’()[\]{}<>,.;:!?—–·]+$/g, '')
    .replace(/\s+/g, ' ');
  if (!cleaned || !/\s/.test(cleaned)) return null;
  if (!/^[A-Za-z][A-Za-z'-]{0,24}(?: [A-Za-z][A-Za-z'-]{0,20}){1,3}$/.test(cleaned)) return null;
  return cleaned;
}

export function isWordEtymologyEligibleServer(word: string | null | undefined): boolean {
  if (!word) return false;
  if (/\s/.test(word)) return false;
  if (word.length < 3) return false;
  if (/^[A-Z]{2,6}$/.test(word)) return false;
  return true;
}

const OFFLINE_PREFIXES: ReadonlyArray<{ affix: string; meaning: string }> = [
  { affix: 'counter', meaning: '反、相对' },
  { affix: 'inter', meaning: '在……之间、相互' },
  { affix: 'trans', meaning: '跨越、转换' },
  { affix: 'super', meaning: '超、在……之上' },
  { affix: 'under', meaning: '在……之下、不足' },
  { affix: 'micro', meaning: '微小' },
  { affix: 'macro', meaning: '宏观、大' },
  { affix: 'multi', meaning: '多' },
  { affix: 'extra', meaning: '超出、额外' },
  { affix: 'hyper', meaning: '过度、超' },
  { affix: 'infra', meaning: '在……之下' },
  { affix: 'intra', meaning: '在……之内' },
  { affix: 'anti', meaning: '反、抗' },
  { affix: 'auto', meaning: '自动、自身' },
  { affix: 'over', meaning: '过度、在……上' },
  { affix: 'post', meaning: '在……之后' },
  { affix: 'semi', meaning: '半' },
  { affix: 'tele', meaning: '远距离' },
  { affix: 'mono', meaning: '单一' },
  { affix: 'poly', meaning: '多' },
  { affix: 'fore', meaning: '预先、在前' },
  { affix: 'sub', meaning: '在……之下、次级' },
  { affix: 'pre', meaning: '预先、在……之前' },
  { affix: 'pro', meaning: '向前、支持' },
  { affix: 'per', meaning: '贯穿、彻底' },
  { affix: 'dis', meaning: '否定、分离' },
  { affix: 'mis', meaning: '错误' },
  { affix: 'non', meaning: '非、无' },
  { affix: 'out', meaning: '超出、向外' },
  { affix: 'con', meaning: '共同、加强' },
  { affix: 'com', meaning: '共同、加强' },
  { affix: 'col', meaning: '共同' },
  { affix: 'sym', meaning: '共同、相同' },
  { affix: 'syn', meaning: '共同、同步' },
  { affix: 'bio', meaning: '生命' },
  { affix: 're', meaning: '再、回' },
  { affix: 'un', meaning: '不、相反' },
  { affix: 'de', meaning: '向下、去除' },
  { affix: 'ex', meaning: '向外、前任' },
  { affix: 'in', meaning: '向内、否定' },
  { affix: 'im', meaning: '向内、否定' },
  { affix: 'co', meaning: '共同' },
];

const OFFLINE_SUFFIXES: ReadonlyArray<{ affix: string; meaning: string }> = [
  { affix: 'ation', meaning: '名词后缀（过程/状态）' },
  { affix: 'ition', meaning: '名词后缀（行为/结果）' },
  { affix: 'ment', meaning: '名词后缀（行为/结果）' },
  { affix: 'ness', meaning: '名词后缀（性质/状态）' },
  { affix: 'tion', meaning: '名词后缀（动作/状态）' },
  { affix: 'sion', meaning: '名词后缀（动作/状态）' },
  { affix: 'able', meaning: '形容词后缀（可……的）' },
  { affix: 'ible', meaning: '形容词后缀（可……的）' },
  { affix: 'ious', meaning: '形容词后缀（充满……的）' },
  { affix: 'eous', meaning: '形容词后缀（具有……性质）' },
  { affix: 'less', meaning: '形容词后缀（无……的）' },
  { affix: 'ical', meaning: '形容词后缀（……学的）' },
  { affix: 'ance', meaning: '名词后缀（状态/性质）' },
  { affix: 'ence', meaning: '名词后缀（状态/性质）' },
  { affix: 'ship', meaning: '名词后缀（关系/身份）' },
  { affix: 'ward', meaning: '方向副词/形容词后缀' },
  { affix: 'ity', meaning: '名词后缀（性质）' },
  { affix: 'ial', meaning: '形容词后缀（属于……的）' },
  { affix: 'ive', meaning: '形容词后缀（具有……倾向）' },
  { affix: 'ous', meaning: '形容词后缀（……的）' },
  { affix: 'ful', meaning: '形容词后缀（充满……的）' },
  { affix: 'ize', meaning: '动词后缀（使……化）' },
  { affix: 'ise', meaning: '动词后缀（使……化）' },
  { affix: 'ify', meaning: '动词后缀（使成为）' },
  { affix: 'ate', meaning: '动词/形容词后缀' },
  { affix: 'ist', meaning: '名词后缀（……者）' },
  { affix: 'ism', meaning: '名词后缀（主义/现象）' },
  { affix: 'ant', meaning: '形容词/名词后缀' },
  { affix: 'ent', meaning: '形容词/名词后缀' },
  { affix: 'ary', meaning: '形容词/名词后缀' },
  { affix: 'ory', meaning: '形容词/名词后缀' },
  { affix: 'al', meaning: '形容词/名词后缀' },
  { affix: 'ic', meaning: '形容词后缀' },
  { affix: 'er', meaning: '名词后缀（人/物）' },
  { affix: 'or', meaning: '名词后缀（人/物）' },
  { affix: 'ly', meaning: '副词后缀（……地）' },
];

const OFFLINE_ROOTS: ReadonlyArray<{
  patterns: string[];
  label: string;
  meaning: string;
  cognates: Array<{ word: string; gloss: string }>;
}> = [
  {
    patterns: ['stant', 'stat', 'sist', 'stan'],
    label: 'stant / sta',
    meaning: '站立、确立',
    cognates: [
      { word: 'substance', gloss: '实质、物质' },
      { word: 'constant', gloss: '恒定的' },
      { word: 'distant', gloss: '遥远的' },
    ],
  },
  {
    patterns: ['struct'],
    label: 'struct',
    meaning: '建造、构筑',
    cognates: [
      { word: 'structure', gloss: '结构' },
      { word: 'construct', gloss: '构建' },
      { word: 'infrastructure', gloss: '基础设施' },
    ],
  },
  {
    patterns: ['spect', 'spic'],
    label: 'spect',
    meaning: '看、观察',
    cognates: [
      { word: 'perspective', gloss: '视角' },
      { word: 'inspect', gloss: '检查' },
      { word: 'respect', gloss: '尊重' },
    ],
  },
  {
    patterns: ['tract'],
    label: 'tract',
    meaning: '拉、牵引',
    cognates: [
      { word: 'abstract', gloss: '抽象的' },
      { word: 'extract', gloss: '提取' },
      { word: 'contract', gloss: '契约、收缩' },
    ],
  },
  {
    patterns: ['duct', 'duc'],
    label: 'duc / duct',
    meaning: '引导、带来',
    cognates: [
      { word: 'introduce', gloss: '引入' },
      { word: 'conduct', gloss: '传导、执行' },
      { word: 'deduce', gloss: '推断' },
    ],
  },
  {
    patterns: ['port'],
    label: 'port',
    meaning: '搬运、携带',
    cognates: [
      { word: 'transport', gloss: '运输' },
      { word: 'portable', gloss: '便携的' },
      { word: 'export', gloss: '导出、出口' },
    ],
  },
  {
    patterns: ['ject'],
    label: 'ject',
    meaning: '投掷、发射',
    cognates: [
      { word: 'project', gloss: '投射、项目' },
      { word: 'inject', gloss: '注入' },
      { word: 'reject', gloss: '拒绝' },
    ],
  },
  {
    patterns: ['mit', 'miss'],
    label: 'mit / miss',
    meaning: '发送、派出',
    cognates: [
      { word: 'transmit', gloss: '传输' },
      { word: 'submit', gloss: '提交' },
      { word: 'permission', gloss: '许可' },
    ],
  },
  {
    patterns: ['form'],
    label: 'form',
    meaning: '形状、形成',
    cognates: [
      { word: 'transform', gloss: '转换' },
      { word: 'perform', gloss: '执行、表现' },
      { word: 'inform', gloss: '通知' },
    ],
  },
  {
    patterns: ['cept', 'cap', 'cip'],
    label: 'cept / cap',
    meaning: '拿、抓取、领会',
    cognates: [
      { word: 'concept', gloss: '概念' },
      { word: 'perceive', gloss: '感知' },
      { word: 'capture', gloss: '捕获' },
    ],
  },
  {
    patterns: ['vers', 'vert'],
    label: 'vers / vert',
    meaning: '转、改变方向',
    cognates: [
      { word: 'convert', gloss: '转换' },
      { word: 'reverse', gloss: '反转' },
      { word: 'diverse', gloss: '多样的' },
    ],
  },
  {
    patterns: ['press'],
    label: 'press',
    meaning: '压、按',
    cognates: [
      { word: 'compress', gloss: '压缩' },
      { word: 'express', gloss: '表达' },
      { word: 'impress', gloss: '留下印象' },
    ],
  },
  {
    patterns: ['scrib', 'script'],
    label: 'scrib / script',
    meaning: '写、记录',
    cognates: [
      { word: 'describe', gloss: '描述' },
      { word: 'subscribe', gloss: '订阅' },
      { word: 'transcript', gloss: '文字稿' },
    ],
  },
  {
    patterns: ['dict'],
    label: 'dict',
    meaning: '说、断言',
    cognates: [
      { word: 'predict', gloss: '预测' },
      { word: 'contradict', gloss: '矛盾' },
      { word: 'verdict', gloss: '裁决' },
    ],
  },
  {
    patterns: ['vis', 'vid'],
    label: 'vis / vid',
    meaning: '看、可见',
    cognates: [
      { word: 'visual', gloss: '视觉的' },
      { word: 'visible', gloss: '可见的' },
      { word: 'evidence', gloss: '证据' },
    ],
  },
  {
    patterns: ['fer'],
    label: 'fer',
    meaning: '带来、承载',
    cognates: [
      { word: 'transfer', gloss: '转移' },
      { word: 'prefer', gloss: '偏好' },
      { word: 'infer', gloss: '推断' },
    ],
  },
  {
    patterns: ['pos', 'pon'],
    label: 'pos / pon',
    meaning: '放置',
    cognates: [
      { word: 'compose', gloss: '组成' },
      { word: 'expose', gloss: '暴露' },
      { word: 'component', gloss: '组件' },
    ],
  },
  {
    patterns: ['tain', 'ten', 'tin'],
    label: 'tain / ten',
    meaning: '握住、保持',
    cognates: [
      { word: 'contain', gloss: '包含' },
      { word: 'maintain', gloss: '维持' },
      { word: 'retain', gloss: '保留' },
    ],
  },
  {
    patterns: ['fact', 'fect', 'fic'],
    label: 'fact / fect',
    meaning: '做、制造',
    cognates: [
      { word: 'effective', gloss: '有效的' },
      { word: 'artifact', gloss: '制品' },
      { word: 'efficient', gloss: '高效的' },
    ],
  },
  {
    patterns: ['grad', 'gress'],
    label: 'grad / gress',
    meaning: '步、走',
    cognates: [
      { word: 'progress', gloss: '进展' },
      { word: 'upgrade', gloss: '升级' },
      { word: 'gradual', gloss: '渐进的' },
    ],
  },
  {
    patterns: ['graph', 'gram'],
    label: 'graph / gram',
    meaning: '写、画、记录',
    cognates: [
      { word: 'paragraph', gloss: '段落' },
      { word: 'diagram', gloss: '图表' },
      { word: 'typography', gloss: '排版' },
    ],
  },
  {
    patterns: ['chron'],
    label: 'chron',
    meaning: '时间',
    cognates: [
      { word: 'synchronous', gloss: '同步的' },
      { word: 'chronic', gloss: '长期的' },
      { word: 'chronology', gloss: '时间线' },
    ],
  },
  {
    patterns: ['rupt'],
    label: 'rupt',
    meaning: '破、断裂',
    cognates: [
      { word: 'interrupt', gloss: '打断' },
      { word: 'disrupt', gloss: '颠覆、扰乱' },
      { word: 'corrupt', gloss: '损坏' },
    ],
  },
  {
    patterns: ['solv', 'solut'],
    label: 'solv / solut',
    meaning: '松开、解决',
    cognates: [
      { word: 'resolve', gloss: '解析、解决' },
      { word: 'solution', gloss: '方案' },
      { word: 'absolute', gloss: '绝对的' },
    ],
  },
];

function splitBasicSyllables(word: string): string {
  const lower = word.toLowerCase();
  if (lower.length <= 4) return lower;
  const parts = lower.match(/[^aeiouy]*[aeiouy]+(?:[^aeiouy](?![aeiouy]))?/gi);
  if (!parts || parts.length <= 1) return lower;
  return parts.join('·');
}

export function analyzeOfflineEtymology(word: string): WordEtymologyPayload {
  const lower = word.toLowerCase();
  if (!isWordEtymologyEligibleServer(word) || lower.length < 3) {
    return { hasEtymology: false, summary: '', parts: [], mnemonic: '', cognates: [], source: 'local' };
  }

  let stem = lower;
  let matchedPrefix: { affix: string; meaning: string } | null = null;
  let matchedSuffix: { affix: string; meaning: string } | null = null;

  for (const p of OFFLINE_PREFIXES) {
    if (stem.startsWith(p.affix) && stem.length - p.affix.length >= 3) {
      matchedPrefix = p;
      stem = stem.slice(p.affix.length);
      break;
    }
  }

  for (const s of OFFLINE_SUFFIXES) {
    if (stem.endsWith(s.affix) && stem.length - s.affix.length >= 3) {
      matchedSuffix = s;
      stem = stem.slice(0, stem.length - s.affix.length);
      break;
    }
  }

  const matchedRoot = OFFLINE_ROOTS.find((r) => r.patterns.some((pat) => stem.includes(pat) || lower.includes(pat)));
  const parts: WordMorphemePartPayload[] = [];
  if (matchedPrefix) {
    parts.push({ part: `${matchedPrefix.affix}-`, kind: 'prefix', meaning: matchedPrefix.meaning });
  }
  if (matchedRoot) {
    parts.push({ part: stem || matchedRoot.label, kind: 'root', meaning: matchedRoot.meaning });
  } else if (matchedPrefix || matchedSuffix) {
    parts.push({ part: stem, kind: 'root', meaning: '核心词干' });
  }
  if (matchedSuffix) {
    parts.push({ part: `-${matchedSuffix.affix}`, kind: 'suffix', meaning: matchedSuffix.meaning });
  }

  if (parts.length < 2 && !matchedRoot) {
    const syllables = splitBasicSyllables(lower);
    return {
      hasEtymology: true,
      summary: syllables,
      parts: [{ part: lower, kind: 'root', meaning: '基础词根' }],
      mnemonic: `基础独立词根「${lower}」${syllables !== lower ? `（按音节切分：${syllables}）` : ''}，建议结合读音节奏与语境例句整体记忆。`,
      cognates: [],
      source: 'local',
    };
  }

  const summary = parts.map((p) => p.part).join(' + ');
  const mnemonic = matchedRoot
    ? `围绕核心词根「${matchedRoot.label}（${matchedRoot.meaning}）」${matchedPrefix ? `加上前缀 ${matchedPrefix.affix}-（${matchedPrefix.meaning}）` : ''}${matchedSuffix ? `与后缀 -${matchedSuffix.affix}` : ''}构词理解更牢。`
    : `拆分为「${parts.map((p) => `${p.part}（${p.meaning}）`).join(' + ')}」，按词缀方向记忆词义。`;
  const cognates = (matchedRoot?.cognates || []).filter((c) => c.word.toLowerCase() !== lower).slice(0, 3);

  return {
    hasEtymology: true,
    summary,
    parts,
    mnemonic,
    cognates,
    source: 'local',
  };
}

export function sanitizeEtymologyPayload(
  raw: unknown,
  currentWord: string,
  source: 'ai' | 'local' = 'ai',
): WordEtymologyPayload {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawParts = Array.isArray(obj.parts) ? obj.parts : [];
  const parts: WordMorphemePartPayload[] = rawParts
    .slice(0, 5)
    .map((item) => {
      const p = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
      const kindRaw = String(p.kind || '').toLowerCase();
      const kind: 'prefix' | 'root' | 'suffix' =
        kindRaw === 'prefix' ? 'prefix' : kindRaw === 'suffix' ? 'suffix' : 'root';
      return {
        part: typeof p.part === 'string' ? p.part.trim().slice(0, 24) : '',
        kind,
        meaning: typeof p.meaning === 'string' ? p.meaning.trim().slice(0, 28) : '',
      };
    })
    .filter((p) => p.part);

  const curLower = currentWord.toLowerCase();
  const rawCognates = Array.isArray(obj.cognates) ? obj.cognates : [];
  const seen = new Set<string>([curLower]);
  const cognates: WordCognatePayload[] = [];
  for (const item of rawCognates) {
    if (cognates.length >= 4) break;
    const c = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const w = extractLookupEnglishWordServer(typeof c.word === 'string' ? c.word : '');
    if (!w || seen.has(w.toLowerCase())) continue;
    seen.add(w.toLowerCase());
    cognates.push({
      word: w,
      gloss: typeof c.gloss === 'string' ? c.gloss.trim().slice(0, 20) : '',
    });
  }

  const mnemonic = typeof obj.mnemonic === 'string' ? obj.mnemonic.trim().slice(0, 120) : '';
  const summary =
    typeof obj.summary === 'string' && obj.summary.trim()
      ? obj.summary.trim().slice(0, 64)
      : parts.map((p) => p.part).join(' + ');
  const hasExplicitFalse = obj.hasEtymology === false;
  const hasEtymology = !hasExplicitFalse && (parts.length > 0 || Boolean(mnemonic));

  return {
    hasEtymology,
    summary: hasEtymology ? summary : '',
    parts: hasEtymology ? parts : [],
    mnemonic: hasEtymology ? mnemonic : '',
    cognates: hasEtymology ? cognates : [],
    source,
  };
}

export function buildEtymologyFromSqlite(
  word: string,
  summary?: string,
  mnemonic?: string,
  cognates?: Array<{ word: string; gloss: string }>,
): WordEtymologyPayload | null {
  const cleanSummary = String(summary || '').trim();
  const cleanMnemonic = String(mnemonic || '').trim();
  const cleanCognates = Array.isArray(cognates) ? cognates.slice(0, 4) : [];
  if (!cleanSummary && !cleanMnemonic) return null;
  const offline = analyzeOfflineEtymology(word);
  return {
    hasEtymology: true,
    summary: cleanSummary || offline?.summary || '',
    parts: offline?.parts || [],
    mnemonic: cleanMnemonic || offline?.mnemonic || '',
    cognates: cleanCognates.length > 0 ? cleanCognates : offline?.cognates || [],
    source: 'local',
  };
}
