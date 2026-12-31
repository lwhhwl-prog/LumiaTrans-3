// Lumina Translate MV3 Worker Module — Dual Phonetics, Etymology, Offline Dict & Deep Explain

function normalizeLookupEnglishWord(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
  if (!cleaned || cleaned.length < 2 || cleaned.length > 36) return '';
  if (!/^[A-Za-z]+(?:-[A-Za-z]+)?$/.test(cleaned)) return '';
  return cleaned;
}

function normalizeLookupEnglishPhrase(raw) {
  const single = normalizeLookupEnglishWord(raw);
  if (single) return single;
  const cleaned = String(raw || '')
    .trim()
    .replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '')
    .replace(/\s+/g, ' ');
  if (!cleaned || cleaned.length < 3 || cleaned.length > 48) return '';
  if (!/^[A-Za-z]+(?:-[A-Za-z]+)?(?:\s+[A-Za-z]+(?:-[A-Za-z]+)?){1,3}$/.test(cleaned)) return '';
  return cleaned;
}

function formatIpaSlashes(raw) {
  const s = String(raw || '').trim().replace(/^\/+|\/+$/g, '').trim();
  return s ? `/${s}/` : '';
}

async function fetchDualPhonetics(word) {
  const key = String(word || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const cached = wordPhoneticCache.get(key);
  if (cached) return cached;
  if (inFlightPhonetics.has(key)) return inFlightPhonetics.get(key);

  const task = (async () => {
    let phoneticUs = '';
    let phoneticUk = '';
    let quickTranslation = '';
    let fullTranslation = '';
    let enDefinition = '';
    let posSummary = '';
    let exampleSentence = '';
    let exampleSentenceZh = '';
    let fromYoudao = false;

    // 1. Primary: Youdao JSON dictionary API (supports both single words & English phrases, zero key)
    try {
      const res = await fetchWithTimeout(
        `https://dict.youdao.com/jsonapi?q=${encodeURIComponent(key)}&dicts=%7B%22count%22%3A2%2C%22dicts%22%3A%5B%5B%22ec%22%2C%22blng_sents_part%22%5D%5D%7D`,
        { method: 'GET' },
        3500
      );
      if (res.ok) {
        const data = await res.json();
        const w = data?.ec?.word?.[0];
        if (w) {
          fromYoudao = true;
          phoneticUs = formatIpaSlashes(w.usphone || w.phone || '');
          phoneticUk = formatIpaSlashes(w.ukphone || w.phone || '');
          if (Array.isArray(w.trs)) {
            const defs = [];
            const posList = [];
            for (const item of w.trs.slice(0, 5)) {
              const t = item?.tr?.[0]?.l?.i?.[0];
              if (t) {
                const cleanLine = String(t).trim();
                if (cleanLine) {
                  defs.push(cleanLine);
                  const pm = /^([a-zA-Z]+\.)\s*/.exec(cleanLine);
                  if (pm && !posList.includes(pm[1])) posList.push(pm[1]);
                }
              }
            }
            quickTranslation = defs.slice(0, 2).join('；').slice(0, 240);
            fullTranslation = defs.join('\n').slice(0, 600);
            posSummary = posList.join(' / ');
          }
        }
        const pair = data?.blng_sents_part?.['sentence-pair']?.[0];
        const rawSent = pair?.sentence || pair?.['sentence-eng'] || '';
        const rawSentZh = pair?.['sentence-translation'] || '';
        if (rawSent) {
          exampleSentence = String(rawSent)
            .replace(/<[^>]+>/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 260);
        }
        if (rawSentZh) {
          exampleSentenceZh = String(rawSentZh)
            .replace(/<[^>]+>/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 260);
        }
      }
    } catch {
      // fall through to secondary source
    }

    // 2. Secondary: Free Dictionary API (single English words only)
    if (!/\s/.test(key) && (!phoneticUs || !phoneticUk || !exampleSentence)) {
      try {
        const res = await fetchWithTimeout(
          `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(key)}`,
          { method: 'GET' },
          3500
        );
        if (res.ok) {
          const entries = await res.json();
          if (Array.isArray(entries)) {
            let fallbackIpa = '';
            for (const entry of entries) {
              if (!fallbackIpa && typeof entry?.phonetic === 'string' && entry.phonetic.trim()) {
                fallbackIpa = formatIpaSlashes(entry.phonetic);
              }
              const list = Array.isArray(entry?.phonetics) ? entry.phonetics : [];
              for (const p of list) {
                const text = typeof p?.text === 'string' ? formatIpaSlashes(p.text) : '';
                const audio = String(p?.audio || '').toLowerCase();
                if (!text) continue;
                if (!fallbackIpa) fallbackIpa = text;
                if (!phoneticUs && (/-us\.mp3|_us\./.test(audio) || audio.includes('/us/'))) {
                  phoneticUs = text;
                } else if (!phoneticUk && (/-uk\.mp3|_uk\.|-gb\.mp3/.test(audio) || audio.includes('/uk/'))) {
                  phoneticUk = text;
                }
              }
              if (Array.isArray(entry?.meanings)) {
                const enDefs = [];
                for (const m of entry.meanings) {
                  const pLabel = m?.partOfSpeech ? `${String(m.partOfSpeech).slice(0, 8)}. ` : '';
                  for (const d of m?.definitions || []) {
                    if (!enDefinition && d?.definition && enDefs.length < 2) {
                      enDefs.push(`${pLabel}${String(d.definition).replace(/\s+/g, ' ').trim()}`);
                    }
                    if (!exampleSentence && d?.example && String(d.example).trim().length > 10) {
                      exampleSentence = String(d.example).replace(/\s+/g, ' ').trim().slice(0, 260);
                    }
                  }
                }
                if (!enDefinition && enDefs.length > 0) {
                  enDefinition = enDefs.join('\n').slice(0, 420);
                }
              }
            }
            if (!phoneticUs && fallbackIpa) phoneticUs = fallbackIpa;
            if (!phoneticUk && fallbackIpa) phoneticUk = fallbackIpa;
          }
        }
      } catch {
        // ignore network failure
      }
    }

    const result = {
      phoneticUs,
      phoneticUk,
      quickTranslation,
      fullTranslation,
      enDefinition,
      posSummary,
      exampleSentence,
      exampleSentenceZh,
      fromYoudao
    };
    if (phoneticUs || phoneticUk || quickTranslation || fullTranslation || exampleSentence || exampleSentenceZh) {
      wordPhoneticCache.set(key, result);
    }
    return result;
  })();

  inFlightPhonetics.set(key, task);
  try {
    return await task;
  } finally {
    inFlightPhonetics.delete(key);
  }
}

const OFFLINE_PREFIXES = [
  ['trans', '跨越/转移'], ['inter', '相互/之间'], ['super', '超过/之上'], ['under', '在…之下'],
  ['counter', '相反/对抗'], ['multi', '多/复合'], ['micro', '微小'], ['macro', '宏观'],
  ['auto', '自动/自身'], ['anti', '反/抗'], ['over', '过度/之上'], ['semi', '半'],
  ['pre', '预先/在前'], ['pro', '向前/支持'], ['sub', '向下/次级'], ['dis', '否定/分离'],
  ['mis', '错误'], ['non', '非/无'], ['out', '超过/向外'], ['con', '共同/加强'],
  ['com', '共同/加强'], ['col', '共同'], ['cor', '共同'], ['sym', '共同'], ['syn', '共同'],
  ['per', '贯穿/彻底'], ['uni', '单一'], ['bi', '双/二'], ['tri', '三'], ['re', '再次/回'],
  ['de', '向下/去除'], ['ex', '向外/前任'], ['in', '向内/否定'], ['im', '向内/否定'],
  ['un', '否定/反'], ['en', '使成为'], ['em', '使成为'], ['ab', '偏离'], ['ad', '趋向']
];

const OFFLINE_ROOTS = [
  ['struct', '建造/结构', [{ word: 'construct', gloss: '建造' }, { word: 'structure', gloss: '结构' }, { word: 'instruct', gloss: '指导' }]],
  ['spect', '看/观察', [{ word: 'inspect', gloss: '检查' }, { word: 'perspective', gloss: '视角' }, { word: 'respect', gloss: '尊重' }]],
  ['dict', '说/断言', [{ word: 'predict', gloss: '预测' }, { word: 'contradict', gloss: '反驳' }, { word: 'verdict', gloss: '裁决' }]],
  ['duct', '引导', [{ word: 'conduct', gloss: '引导/实施' }, { word: 'deduce', gloss: '推断' }, { word: 'produce', gloss: '生产' }]],
  ['port', '搬运/携带', [{ word: 'transport', gloss: '运输' }, { word: 'import', gloss: '进口' }, { word: 'support', gloss: '支持' }]],
  ['fer', '带来/承载', [{ word: 'transfer', gloss: '转移' }, { word: 'infer', gloss: '推断' }, { word: 'prefer', gloss: '偏爱' }]],
  ['mit', '发送/派出', [{ word: 'transmit', gloss: '传输' }, { word: 'submit', gloss: '提交' }, { word: 'permit', gloss: '允许' }]],
  ['miss', '发送/派出', [{ word: 'mission', gloss: '任务' }, { word: 'dismiss', gloss: '解散' }, { word: 'emission', gloss: '排放' }]],
  ['pos', '放置', [{ word: 'compose', gloss: '组成' }, { word: 'expose', gloss: '暴露' }, { word: 'propose', gloss: '提议' }]],
  ['pon', '放置', [{ word: 'component', gloss: '组件' }, { word: 'postpone', gloss: '推迟' }, { word: 'opponent', gloss: '对手' }]],
  ['stant', '站立/存在', [{ word: 'constant', gloss: '恒定的' }, { word: 'instance', gloss: '实例' }, { word: 'substance', gloss: '实质' }]],
  ['stat', '站立/状态', [{ word: 'status', gloss: '状态' }, { word: 'static', gloss: '静态的' }, { word: 'establish', gloss: '建立' }]],
  ['sist', '站立/坚持', [{ word: 'persist', gloss: '坚持' }, { word: 'consist', gloss: '组成' }, { word: 'resist', gloss: '抵抗' }]],
  ['press', '压/按', [{ word: 'compress', gloss: '压缩' }, { word: 'express', gloss: '表达' }, { word: 'impress', gloss: '使印象深刻' }]],
  ['tract', '拉/拖', [{ word: 'extract', gloss: '提取' }, { word: 'abstract', gloss: '抽象' }, { word: 'attract', gloss: '吸引' }]],
  ['scrib', '写/刻画', [{ word: 'describe', gloss: '描述' }, { word: 'subscribe', gloss: '订阅' }, { word: 'transcribe', gloss: '转录' }]],
  ['script', '写/文本', [{ word: 'manuscript', gloss: '手稿' }, { word: 'transcript', gloss: '文字记录' }, { word: 'description', gloss: '描述' }]],
  ['vis', '看/见', [{ word: 'visible', gloss: '可见的' }, { word: 'revise', gloss: '修订' }, { word: 'supervise', gloss: '监督' }]],
  ['vid', '看/见', [{ word: 'evident', gloss: '明显的' }, { word: 'provide', gloss: '提供' }, { word: 'video', gloss: '视频' }]],
  ['form', '形状/形成', [{ word: 'transform', gloss: '转变' }, { word: 'reform', gloss: '改革' }, { word: 'inform', gloss: '通知' }]],
  ['rupt', '打破/断裂', [{ word: 'disrupt', gloss: '扰乱' }, { word: 'interrupt', gloss: '打断' }, { word: 'corrupt', gloss: '腐败' }]],
  ['ject', '投掷/抛出', [{ word: 'project', gloss: '投射/项目' }, { word: 'reject', gloss: '拒绝' }, { word: 'inject', gloss: '注入' }]],
  ['vert', '转/改变方向', [{ word: 'convert', gloss: '转换' }, { word: 'invert', gloss: '倒置' }, { word: 'divert', gloss: '转移' }]],
  ['vers', '转/朝向', [{ word: 'reverse', gloss: '逆转' }, { word: 'diverse', gloss: '多样的' }, { word: 'version', gloss: '版本' }]],
  ['tain', '握住/保持', [{ word: 'maintain', gloss: '维持' }, { word: 'contain', gloss: '包含' }, { word: 'retain', gloss: '保留' }]],
  ['tend', '伸展/趋向', [{ word: 'extend', gloss: '延伸' }, { word: 'intend', gloss: '打算' }, { word: 'attend', gloss: '参加' }]],
  ['cept', '拿取/领会', [{ word: 'concept', gloss: '概念' }, { word: 'accept', gloss: '接受' }, { word: 'perceive', gloss: '感知' }]],
  ['cap', '拿取/容纳', [{ word: 'capture', gloss: '捕获' }, { word: 'capable', gloss: '有能力的' }, { word: 'capacity', gloss: '容量' }]],
  ['cred', '相信/信任', [{ word: 'credible', gloss: '可信的' }, { word: 'credit', gloss: '信用' }, { word: 'incredible', gloss: '难以置信的' }]],
  ['log', '言语/学科/逻辑', [{ word: 'logic', gloss: '逻辑' }, { word: 'dialogue', gloss: '对话' }, { word: 'analogy', gloss: '类比' }]],
  ['graph', '书写/记录', [{ word: 'graphic', gloss: '图形的' }, { word: 'paragraph', gloss: '段落' }, { word: 'biography', gloss: '传记' }]],
  ['chron', '时间', [{ word: 'chronic', gloss: '慢性的' }, { word: 'synchronize', gloss: '同步' }, { word: 'chronology', gloss: '年表' }]],
  ['path', '感受/情感', [{ word: 'empathy', gloss: '共情' }, { word: 'sympathy', gloss: '同情' }, { word: 'apathy', gloss: '冷漠' }]],
  ['pel', '推动/驱使', [{ word: 'compel', gloss: '强迫' }, { word: 'propel', gloss: '推进' }, { word: 'expel', gloss: '驱逐' }]],
  ['puls', '推动/搏动', [{ word: 'impulse', gloss: '冲动' }, { word: 'compulsive', gloss: '强迫性的' }, { word: 'repulse', gloss: '击退' }]],
  ['flu', '流动', [{ word: 'fluent', gloss: '流利的' }, { word: 'influence', gloss: '影响' }, { word: 'fluctuate', gloss: '波动' }]],
  ['gen', '产生/种类', [{ word: 'generate', gloss: '生成' }, { word: 'generic', gloss: '通用的' }, { word: 'genuine', gloss: '真正的' }]],
  ['sens', '感觉/知觉', [{ word: 'sensitive', gloss: '敏感的' }, { word: 'consensus', gloss: '共识' }, { word: 'sensation', gloss: '感觉' }]],
  ['sent', '感觉/同意', [{ word: 'consent', gloss: '同意' }, { word: 'resent', gloss: '怨恨' }, { word: 'sentiment', gloss: '情绪' }]],
  ['sign', '标记/信号', [{ word: 'significant', gloss: '显著的' }, { word: 'design', gloss: '设计' }, { word: 'assign', gloss: '分配' }]],
  ['solv', '松开/解决', [{ word: 'resolve', gloss: '解决' }, { word: 'dissolve', gloss: '溶解' }, { word: 'evolve', gloss: '演化' }]],
  ['volv', '滚动/旋转', [{ word: 'evolve', gloss: '演变' }, { word: 'involve', gloss: '涉及' }, { word: 'revolve', gloss: '旋转' }]],
  ['clar', '清楚/明亮', [{ word: 'clarity', gloss: '清晰度' }, { word: 'clarify', gloss: '澄清' }, { word: 'declare', gloss: '声明' }]],
  ['lumin', '光/照亮', [{ word: 'luminous', gloss: '发光的' }, { word: 'illuminate', gloss: '照亮' }, { word: 'luminance', gloss: '亮度' }]],
  ['cogn', '知道/认知', [{ word: 'recognize', gloss: '识别' }, { word: 'cognitive', gloss: '认知的' }, { word: 'incognito', gloss: '隐姓埋名的' }]],
  ['fin', '界限/结束', [{ word: 'define', gloss: '定义' }, { word: 'finite', gloss: '有限的' }, { word: 'refine', gloss: '精炼' }]],
  ['act', '做/行动', [{ word: 'interact', gloss: '互动' }, { word: 'react', gloss: '反应' }, { word: 'activate', gloss: '激活' }]],
  ['fac', '做/制造', [{ word: 'factor', gloss: '因素' }, { word: 'facilitate', gloss: '促进' }, { word: 'manufacture', gloss: '制造' }]],
  ['fect', '做/造成', [{ word: 'effect', gloss: '效果' }, { word: 'affect', gloss: '影响' }, { word: 'perfect', gloss: '完美' }]],
  ['grad', '步/级', [{ word: 'gradual', gloss: '逐渐的' }, { word: 'upgrade', gloss: '升级' }, { word: 'degrade', gloss: '降级' }]],
  ['gress', '走/行进', [{ word: 'progress', gloss: '进步' }, { word: 'regress', gloss: '退步' }, { word: 'aggressive', gloss: '进取的' }]]
];

const OFFLINE_SUFFIXES = [
  ['ization', '名词后缀（…化）'], ['isation', '名词后缀（…化）'], ['ational', '形容词后缀'],
  ['ibility', '名词后缀（可…性）'], ['ability', '名词后缀（可…性）'], ['fulness', '名词后缀'],
  ['ment', '名词后缀（行为/结果）'], ['tion', '名词后缀（行为/状态）'], ['sion', '名词后缀（行为/状态）'],
  ['tial', '形容词后缀（…的）'], ['cial', '形容词后缀（…的）'], ['ible', '形容词后缀（可…的）'],
  ['able', '形容词后缀（可…的）'], ['less', '形容词后缀（无…的）'], ['ness', '名词后缀（性质/状态）'],
  ['ship', '名词后缀（关系/身份）'], ['hood', '名词后缀（时期/状态）'], ['ward', '副词/形容词后缀（朝向）'],
  ['ance', '名词后缀（性质/状态）'], ['ence', '名词后缀（性质/状态）'], ['tive', '形容词后缀（具有…性质）'],
  ['sive', '形容词后缀（具有…性质）'], ['ical', '形容词后缀（…学的）'], ['ious', '形容词后缀（充满…的）'],
  ['eous', '形容词后缀（充满…的）'], ['ize', '动词后缀（使…化）'], ['ise', '动词后缀（使…化）'],
  ['ify', '动词后缀（使…化）'], ['ate', '动词/形容词后缀'], ['ity', '名词后缀（性质/程度）'],
  ['ive', '形容词后缀（…的）'], ['ous', '形容词后缀（充满…的）'], ['ful', '形容词后缀（充满…的）'],
  ['ist', '名词后缀（…者）'], ['ism', '名词后缀（…主义）'], ['ing', '动名词/现在分词后缀'],
  ['ed', '过去分词/形容词后缀'], ['al', '形容词/名词后缀'], ['ic', '形容词后缀（…的）'],
  ['er', '名词后缀（执行者）'], ['or', '名词后缀（执行者）'], ['ly', '副词后缀（…地）']
];

function analyzeOfflineEtymology(word) {
  const lower = word.toLowerCase();
  const parts = [];
  let rest = lower;

  let matchedPrefix = null;
  for (const [p, gloss] of OFFLINE_PREFIXES) {
    if (rest.startsWith(p) && rest.length - p.length >= 3) {
      matchedPrefix = [p, gloss];
      rest = rest.slice(p.length);
      break;
    }
  }

  let matchedSuffix = null;
  for (const [s, gloss] of OFFLINE_SUFFIXES) {
    if (rest.endsWith(s) && rest.length - s.length >= 3) {
      matchedSuffix = [s, gloss];
      rest = rest.slice(0, rest.length - s.length);
      break;
    }
  }

  let matchedRoot = null;
  for (const entry of OFFLINE_ROOTS) {
    if (rest.includes(entry[0]) || lower.includes(entry[0])) {
      matchedRoot = entry;
      break;
    }
  }

  if (matchedPrefix) {
    parts.push({ text: `${matchedPrefix[0]}-`, kind: 'prefix', gloss: matchedPrefix[1] });
  }
  if (matchedRoot) {
    parts.push({ text: matchedRoot[0], kind: 'root', gloss: matchedRoot[1] });
  } else if (rest) {
    parts.push({ text: rest, kind: 'root', gloss: '核心词干' });
  }
  if (matchedSuffix) {
    parts.push({ text: `-${matchedSuffix[0]}`, kind: 'suffix', gloss: matchedSuffix[1] });
  }

  const cognates = matchedRoot
    ? matchedRoot[2].filter((c) => c.word.toLowerCase() !== lower).slice(0, 3)
    : [];

  let mnemonic = '';
  if (matchedRoot && matchedPrefix && matchedSuffix) {
    mnemonic = `前缀 ${matchedPrefix[0]}-（${matchedPrefix[1]}）+ 词根 ${matchedRoot[0]}（${matchedRoot[1]}）+ 后缀 -${matchedSuffix[0]}（${matchedSuffix[1]}），合义即“${word}”。`;
  } else if (matchedRoot && matchedPrefix) {
    mnemonic = `由 ${matchedPrefix[0]}-（${matchedPrefix[1]}）引导核心词根 ${matchedRoot[0]}（${matchedRoot[1]}），顺着动作方向即可记住词义。`;
  } else if (matchedRoot && matchedSuffix) {
    mnemonic = `核心词根 ${matchedRoot[0]}（${matchedRoot[1]}）加后缀 -${matchedSuffix[0]}（${matchedSuffix[1]}），按词根引申记忆更牢固。`;
  } else if (matchedRoot) {
    mnemonic = `抓住核心词根 ${matchedRoot[0]}（${matchedRoot[1]}），结合常见同根词串联记忆。`;
  } else if (matchedPrefix || matchedSuffix) {
    mnemonic = `可拆分为 ${parts.map((p) => `${p.text}（${p.gloss}）`).join(' + ')}；配置大模型密钥可解锁更精准的词源故事与同根词。`;
  } else {
    mnemonic = `基础单根词（${lower}），建议结合语境联想与读音整体记忆；配置 DeepSeek / Gemini / Qwen 密钥后可生成深度词源助记。`;
  }

  return { parts, mnemonic, cognates, source: 'offline' };
}

function sanitizeEtymologyPayload(raw, word, source) {
  if (!raw || typeof raw !== 'object') return null;
  const rawParts = Array.isArray(raw.parts) ? raw.parts : [];
  const parts = rawParts
    .slice(0, 6)
    .map((p) => {
      const text = typeof p?.text === 'string' ? p.text.trim().slice(0, 32) : '';
      const gloss = typeof p?.gloss === 'string' ? p.gloss.trim().slice(0, 36) : '';
      const kind = p?.kind === 'prefix' || p?.kind === 'root' || p?.kind === 'suffix' ? p.kind : 'root';
      return { text, kind, gloss };
    })
    .filter((p) => p.text);

  const mnemonic = typeof raw.mnemonic === 'string' ? raw.mnemonic.trim().slice(0, 200) : '';
  const lower = word.toLowerCase();
  const rawCognates = Array.isArray(raw.cognates) ? raw.cognates : [];
  const seen = new Set([lower]);
  const cognates = [];
  for (const c of rawCognates) {
    const w = normalizeLookupEnglishWord(c?.word || '');
    if (!w || seen.has(w.toLowerCase())) continue;
    seen.add(w.toLowerCase());
    cognates.push({
      word: w.toLowerCase(),
      gloss: typeof c?.gloss === 'string' ? c.gloss.trim().slice(0, 24) : ''
    });
    if (cognates.length >= 4) break;
  }

  if (parts.length === 0 && !mnemonic) return null;
  return { parts, mnemonic, cognates, source };
}

const EXTENSION_LLM_PRIORITY = ['deepseek', 'gemini', 'qwen', 'custom-openai'];

function isExtensionLlmConfigured(settings, provider) {
  const keys = settings?.apiKeys || {};
  if (String(keys[provider] || '').trim()) return true;
  if (provider === 'custom-openai') {
    const ep = String(settings?.endpoints?.['custom-openai'] || '').trim();
    return /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(ep);
  }
  return false;
}

function pickAvailableExtensionLlm(settings, preferredProvider) {
  if (
    EXTENSION_LLM_PRIORITY.includes(preferredProvider) &&
    isExtensionLlmConfigured(settings, preferredProvider)
  ) {
    return preferredProvider;
  }
  for (const candidate of EXTENSION_LLM_PRIORITY) {
    if (isExtensionLlmConfigured(settings, candidate)) {
      return candidate;
    }
  }
  return null;
}

async function fetchWordEtymology(settings, preferredProvider, word) {
  const key = word.toLowerCase();
  const cached = wordEtymologyCache.get(key);
  if (cached) return cached;
  if (inFlightEtymology.has(key)) return inFlightEtymology.get(key);

  const task = (async () => {
    const llmProvider = pickAvailableExtensionLlm(settings, preferredProvider);

    if (!llmProvider) {
      return analyzeOfflineEtymology(word);
    }

    const prompt = {
      system: [
        '你是英语词源与词根词缀记忆专家。请对给定英文单词做极简、精准、易记的词根词缀拆解，并严格只输出一个合法 JSON 对象（禁止任何 Markdown 围栏或多余文字）：',
        '{',
        '  "parts": [{"text": "sub-", "kind": "prefix", "gloss": "向下/基础"}, {"text": "stant", "kind": "root", "gloss": "站立/存在"}, {"text": "-ial", "kind": "suffix", "gloss": "形容词"}],',
        '  "mnemonic": "一句话核心助记（不超过45个汉字，直击词根到词义的逻辑桥梁）",',
        '  "cognates": [{"word": "substance", "gloss": "实质"}, {"word": "constant", "gloss": "恒定的"}, {"word": "instance", "gloss": "实例"}]',
        '}',
        '要求：parts 仅含 prefix/root/suffix 三种 kind；若为不可再分的原生基础词，parts 仅放 1 个 root 并在 mnemonic 中给出精准词源/联想记忆；cognates 给 2-3 个高频同根英语单词。'
      ].join('\n'),
      user: key,
      resolvedTarget: 'zh-CN'
    };

    try {
      const comp = await runExtensionLlmRaw(settings, llmProvider, prompt, {
        deepseekThinking: 'disabled',
        qwenThinking: 'disabled'
      });
      const parsed = extractJsonObjectFromText(comp.text);
      const clean = sanitizeEtymologyPayload(parsed, word, 'ai');
      if (clean) {
        clean.provider = llmProvider;
        clean.model = comp.model || '';
        wordEtymologyCache.set(key, clean);
        return clean;
      }
    } catch {
      // fall back cleanly to offline heuristics
    }

    return analyzeOfflineEtymology(word);
  })();

  inFlightEtymology.set(key, task);
  try {
    return await task;
  } finally {
    inFlightEtymology.delete(key);
  }
}

const DEFAULT_SHARD_KEYS = [
  'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm',
  'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z', 'other'
];

function decodeOfflineDictRow(word, row, inBooks) {
  if (!Array.isArray(row)) return null;
  const rawPh = String(row[0] || '').trim();
  const phonetic = rawPh ? `/${rawPh.replace(/^\/+|\/+$/g, '')}/` : '';
  const rawUk = String(row[14] || '').trim();
  const rawUs = String(row[15] || '').trim();
  const phoneticUk = rawUk ? `/${rawUk.replace(/^\/+|\/+$/g, '')}/` : phonetic;
  const phoneticUs = rawUs ? `/${rawUs.replace(/^\/+|\/+$/g, '')}/` : phonetic;
  const translation = String(row[1] || '');
  const definition = String(row[2] || '');
  const pos = String(row[3] || '');
  const tag = String(row[4] || '');
  const collins = Number(row[5] || 0);
  const oxford = Number(row[6] || 0);
  const bnc = Number(row[7] || 0);
  const frq = Number(row[8] || 0);
  const exchange = String(row[9] || '');
  const etymologySummary = String(row[10] || '');
  const etymologyMnemonic = String(row[11] || '');
  const dbCore = globalThis.LuminaCore?.db;
  const cognates = dbCore?.normalizeCompactCognates
    ? dbCore.normalizeCompactCognates(row[12])
    : Array.isArray(row[12])
      ? row[12].map((c) => (Array.isArray(c) ? { word: String(c[0] || ''), gloss: String(c[1] || '') } : c))
      : [];
  const examples = dbCore?.normalizeCompactExamples
    ? dbCore.normalizeCompactExamples(row[13])
    : Array.isArray(row[13])
      ? row[13].map((e) => (Array.isArray(e) ? { en: String(e[0] || ''), zh: String(e[1] || '') } : e))
      : [];
  const cefr = String(row[16] || '').trim().toUpperCase();
  const collocations = dbCore?.normalizeCompactCollocations
    ? dbCore.normalizeCompactCollocations(row[17])
    : Array.isArray(row[17])
      ? row[17]
          .map((c) => (Array.isArray(c) ? { phrase: String(c[0] || '').trim(), zh: String(c[1] || '').trim() } : c))
          .filter((c) => c && c.phrase)
      : [];
  const examSenses = dbCore?.normalizeCompactExamSenses
    ? dbCore.normalizeCompactExamSenses(row[18])
    : Array.isArray(row[18])
      ? row[18]
          .map((s) =>
            Array.isArray(s)
              ? { pos: String(s[0] || '').trim(), meaning: String(s[1] || '').trim(), en: String(s[2] || '').trim(), zh: String(s[3] || '').trim() }
              : s
          )
          .filter((s) => s && s.meaning)
      : [];
  const confusables = dbCore?.normalizeCompactConfusables
    ? dbCore.normalizeCompactConfusables(row[19])
    : Array.isArray(row[19])
      ? row[19]
          .map((c) => (Array.isArray(c) ? { word: String(c[0] || '').trim(), diff: String(c[1] || '').trim() } : c))
          .filter((c) => c && c.word)
      : [];
  const usageNote = String(row[20] || '').trim();
  return {
    word,
    phonetic: phoneticUs || phonetic,
    phoneticUs,
    phoneticUk,
    cefr,
    collocations,
    examSenses,
    confusables,
    usageNote,
    translation,
    definition,
    pos,
    tag,
    collins,
    oxford,
    bnc,
    frq,
    exchange,
    etymologySummary,
    etymologyMnemonic,
    cognates,
    examples,
    inBooks: inBooks || []
  };
}

async function fetchDictShardByKey(shardKey) {
  const safeKey = String(shardKey || '').trim().toLowerCase();
  if (!/^([a-z]|other)$/.test(safeKey)) return null;
  const dbCore = globalThis.LuminaCore?.db;
  try {
    const gzRes = await fetch(chrome.runtime.getURL(`data/shards/${safeKey}.json.gz`));
    if (gzRes.ok) {
      return dbCore?.decompressGzipJson ? await dbCore.decompressGzipJson(gzRes) : null;
    }
  } catch {
    // Fall back to legacy uncompressed shard if present
  }
  try {
    const res = await fetch(chrome.runtime.getURL(`data/shards/${safeKey}.json`));
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

let idbHydrationPromise = null;
async function ensureIdbHydrationAndMigration() {
  if (idbHydrationPromise) return idbHydrationPromise;
  idbHydrationPromise = (async () => {
    try {
      // 1. Lossless v1.7.x migration -> unified word_memory & compact luminaHighlightSet
      await globalThis.LuminaCore.db.migrateV1StorageToIdb({
        get: (keys) => chrome.storage.local.get(keys),
        set: (items) => chrome.storage.local.set(items)
      });

      // 2. Check shard manifest hash and stream-hydrate IndexedDB shard-by-shard (low peak RAM)
      const manifestUrl = chrome.runtime.getURL('data/shards/manifest.json');
      const manifestRes = await fetch(manifestUrl);
      const manifest = manifestRes.ok ? await manifestRes.json() : null;
      const dictHash = manifest?.dictHash || 'v2.1.11';

      const currentHash = await globalThis.LuminaCore.db.getMeta('dict_version_hash');
      const currentStatus = await globalThis.LuminaCore.db.getMeta('dict_hydration_status');
      if (currentHash === dictHash && currentStatus === 'ready') {
        return;
      }

      const booksRes = await fetch(chrome.runtime.getURL('data/wordbooks.json'));
      const booksJson = booksRes.ok ? await booksRes.json() : null;
      const shardKeys =
        manifest?.shards && typeof manifest.shards === 'object'
          ? Object.keys(manifest.shards)
          : DEFAULT_SHARD_KEYS;

      await globalThis.LuminaCore.db.hydrateDictionaryFromShards(
        shardKeys,
        fetchDictShardByKey,
        booksJson,
        dictHash,
        { batchSize: 3000 }
      );
    } catch (err) {
      console.warn('[Lumina IDB v2] Background hydration/migration deferred:', err);
    } finally {
      idbHydrationPromise = null;
    }
  })();
  return idbHydrationPromise;
}

const PRESET_BOOK_OVERRIDES_KEY = 'luminaExtPresetBookOverrides';
let cachedPresetWordbooksMap = null;
let presetWordbooksLoadPromise = null;

async function loadPresetWordbooksIndex() {
  if (cachedPresetWordbooksMap) return cachedPresetWordbooksMap;
  if (presetWordbooksLoadPromise) return presetWordbooksLoadPromise;
  presetWordbooksLoadPromise = (async () => {
    const map = new Map();
    try {
      const res = await fetch(chrome.runtime.getURL('data/wordbooks.json'));
      if (res.ok) {
        const json = await res.json();
        const rawBooks = Array.isArray(json?.books) ? json.books : [];
        const dbCore = globalThis.LuminaCore?.db;
        for (const b of rawBooks) {
          if (!b || !b.id) continue;
          const wordSet = new Set();
          const expanded = dbCore?.expandWordbookWords
            ? dbCore.expandWordbookWords(b)
            : Array.isArray(b.words)
              ? b.words.map((w) => ({ word: Array.isArray(w) ? w[0] : w }))
              : [];
          for (const item of expanded) {
            const k = normalizeVocabKey(item?.word || item);
            if (k) wordSet.add(k);
          }
          map.set(b.id, {
            id: b.id,
            name: String(b.name || b.id),
            category: String(b.category || 'academic'),
            wordSet,
            baseCount: wordSet.size
          });
        }
      }
    } catch {
      // Fallback to static catalog names if wordbooks.json unavailable
    }
    const catalog = globalThis.LuminaCore?.defaultFavorite?.PRESET_WORDBOOK_CATALOG || [];
    for (const meta of catalog) {
      if (!map.has(meta.id)) {
        map.set(meta.id, {
          id: meta.id,
          name: meta.name,
          category: meta.category,
          wordSet: new Set(),
          baseCount: 0
        });
      }
    }
    cachedPresetWordbooksMap = map;
    return map;
  })().finally(() => {
    presetWordbooksLoadPromise = null;
  });
  return presetWordbooksLoadPromise;
}

async function lookupWordBooksFromIdb(canonicalWord) {
  const key = normalizeVocabKey(canonicalWord);
  if (!key) return [];
  const bookMap = new Map();
  let usedIdb = false;
  try {
    const db = await globalThis.LuminaCore.db.openLuminaDb();
    const status = await globalThis.LuminaCore.db.getMeta('dict_hydration_status');
    if (status === 'ready') {
      usedIdb = true;
      const tx = db.transaction(['wordbook_items', 'wordbooks_meta'], 'readonly');
      const itemsStore = tx.objectStore('wordbook_items');
      const metaStore = tx.objectStore('wordbooks_meta');
      const rows = await new Promise((resolve) => {
        const req = itemsStore.index('by_word').getAll(key);
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => resolve([]);
      });
      if (rows.length) {
        const metas = await new Promise((resolve) => {
          const req = metaStore.getAll();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => resolve([]);
        });
        const metaById = new Map(metas.map((m) => [m.id, m.name]));
        for (const r of rows) {
          if (!bookMap.has(r.bookId)) {
            bookMap.set(r.bookId, metaById.get(r.bookId) || r.bookId);
          }
        }
      }
    }
  } catch {
    // fallback below
  }

  if (!usedIdb) {
    try {
      const presetIndex = await loadPresetWordbooksIndex();
      for (const [id, info] of presetIndex.entries()) {
        if (info.wordSet.has(key)) {
          bookMap.set(id, info.name);
        }
      }
    } catch {
      // ignore
    }
  }

  // Merge user preset overrides (added / removed) so inBooks is always live
  try {
    const store = await chrome.storage.local.get(PRESET_BOOK_OVERRIDES_KEY);
    const overrides = store?.[PRESET_BOOK_OVERRIDES_KEY];
    if (overrides && typeof overrides === 'object') {
      const presetIndex = await loadPresetWordbooksIndex();
      for (const [bookId, rawOv] of Object.entries(overrides)) {
        if (!rawOv || typeof rawOv !== 'object') continue;
        const removed = Array.isArray(rawOv.removed) ? rawOv.removed : [];
        const added = Array.isArray(rawOv.added) ? rawOv.added : [];
        if (removed.some((w) => normalizeVocabKey(w) === key)) {
          bookMap.delete(bookId);
          continue;
        }
        if (added.some((it) => normalizeVocabKey(Array.isArray(it) ? it[0] : it) === key)) {
          const name =
            presetIndex.get(bookId)?.name ||
            globalThis.LuminaCore?.defaultFavorite?.getPresetWordbookMeta?.(bookId)?.name ||
            bookId;
          bookMap.set(bookId, name);
        }
      }
    }
  } catch {
    // ignore
  }

  return Array.from(bookMap.entries()).map(([id, name]) => ({ id, name }));
}

async function handleCheckBookWord(payload) {
  const key = normalizeVocabKey(payload?.word || '');
  let bookId = String(payload?.bookId || '').trim();
  const stored = await chrome.storage.local.get([
    'luminaExtVocabPrefs',
    'luminaExtCustomBooks',
    PRESET_BOOK_OVERRIDES_KEY,
    VOCAB_STORAGE_KEY
  ]);
  if (!bookId) {
    const prefFav = stored?.luminaExtVocabPrefs?.defaultFavoriteBookId;
    bookId = typeof prefFav === 'string' && prefFav.trim() ? prefFav.trim() : 'my-favorites';
  }
  if (!key) {
    return { bookId, word: '', saved: false, bookName: '我的生词本' };
  }
  if (bookId === 'my-favorites') {
    const entries = Array.isArray(stored?.[VOCAB_STORAGE_KEY]) ? stored[VOCAB_STORAGE_KEY] : [];
    return {
      bookId: 'my-favorites',
      word: key,
      saved: entries.some((e) => e && e.id === key),
      bookName: '我的生词本'
    };
  }
  const customBooks = Array.isArray(stored?.luminaExtCustomBooks) ? stored.luminaExtCustomBooks : [];
  const customBook = customBooks.find((b) => b && b.id === bookId);
  if (customBook) {
    const words = Array.isArray(customBook.words) ? customBook.words : [];
    const saved = words.some((it) => normalizeVocabKey(Array.isArray(it) ? it[0] : it) === key);
    return {
      bookId: customBook.id,
      word: key,
      saved,
      bookName: String(customBook.name || '自定义单词本')
    };
  }
  const presetIndex = await loadPresetWordbooksIndex();
  const presetInfo = presetIndex.get(bookId);
  if (presetInfo) {
    const overrides = stored?.[PRESET_BOOK_OVERRIDES_KEY] || {};
    const ov = overrides[bookId];
    const baseHasWord = presetInfo.wordSet.has(key);
    const checkFn = globalThis.LuminaCore?.defaultFavorite?.isWordInPresetBook;
    const saved = checkFn
      ? checkFn({ word: key, baseHasWord, override: ov })
      : (() => {
          const removed = Array.isArray(ov?.removed) ? ov.removed : [];
          if (removed.some((w) => normalizeVocabKey(w) === key)) return false;
          const added = Array.isArray(ov?.added) ? ov.added : [];
          if (added.some((it) => normalizeVocabKey(Array.isArray(it) ? it[0] : it) === key)) return true;
          return baseHasWord;
        })();
    return {
      bookId: presetInfo.id,
      word: key,
      saved,
      bookName: presetInfo.name,
      isPreset: true
    };
  }
  const entries = Array.isArray(stored?.[VOCAB_STORAGE_KEY]) ? stored[VOCAB_STORAGE_KEY] : [];
  return {
    bookId: 'my-favorites',
    word: key,
    saved: entries.some((e) => e && e.id === key),
    bookName: '我的生词本'
  };
}

async function maybeWritebackWordOverlay(settings, candidate) {
  try {
    if (!settings || settings.dictOverlayWriteback !== true) return null;
    const upsert = globalThis.LuminaCore?.db?.upsertDictUserOverlay;
    if (typeof upsert !== 'function') return null;
    return await upsert(candidate, {
      enabled: true,
      loadShard: fetchDictShardByKey
    });
  } catch {
    return null;
  }
}

async function lookupOfflineEcdictWord(rawWord, options = {}) {
  const norm = String(rawWord || '').trim().toLowerCase();
  if (!norm) return null;

  // Kick off background IDB hydration non-blocking if not already ready
  void ensureIdbHydrationAndMigration();

  let includeOverlay = false;
  if (typeof options.includeOverlay === 'boolean') {
    includeOverlay = options.includeOverlay;
  } else {
    try {
      const s = await getSettings();
      includeOverlay = s.dictOverlayWriteback === true;
    } catch {
      includeOverlay = false;
    }
  }

  // Zero-spike lookup: IndexedDB lumina_db_v2 (if hydrated) or compact 100-400KB first-letter shard fallback
  try {
    const hit = await globalThis.LuminaCore.db.lookupDictWord(norm, {
      loadShard: fetchDictShardByKey,
      includeOverlay
    });
    if (hit && hit.entry) {
      const tuple = Array.isArray(hit.entry.tuple) ? hit.entry.tuple : null;
      const inBooks = await lookupWordBooksFromIdb(hit.canonicalWord);
      if (tuple) {
        const rec = decodeOfflineDictRow(hit.canonicalWord, tuple, inBooks);
        if (rec && hit.entry.p_uk && !rec.phoneticUk) {
          rec.phoneticUk = formatIpaSlashes(hit.entry.p_uk);
        }
        return {
          record: rec,
          canonicalWord: hit.canonicalWord,
          matchedViaLemma: hit.matchedViaLemma,
          fromOverlay: Boolean(hit.fromOverlay),
          ...(hit.overlayKind ? { overlayKind: hit.overlayKind } : {}),
          ...(hit.overlaySource ? { overlaySource: hit.overlaySource } : {}),
          ...(hit.matchedViaLemma ? { inflectedFrom: norm } : {})
        };
      }
      return {
        record: {
          word: hit.canonicalWord,
          phonetic: hit.entry.p_us ? formatIpaSlashes(hit.entry.p_us) : '',
          phoneticUs: hit.entry.p_us ? formatIpaSlashes(hit.entry.p_us) : '',
          phoneticUk: hit.entry.p_uk ? formatIpaSlashes(hit.entry.p_uk) : '',
          cefr: hit.entry.cefr || '',
          collocations: Array.isArray(hit.entry.collocations) ? hit.entry.collocations : [],
          examSenses: Array.isArray(hit.entry.examSenses) ? hit.entry.examSenses : [],
          confusables: Array.isArray(hit.entry.confusables) ? hit.entry.confusables : [],
          usageNote: hit.entry.usageNote || '',
          translation: hit.entry.t || '',
          definition: hit.entry.d || '',
          pos: hit.entry.pos || '',
          tag: hit.entry.tag || '',
          collins: hit.entry.collins || 0,
          oxford: hit.entry.oxford || 0,
          bnc: hit.entry.bnc || 0,
          frq: hit.entry.frq || 0,
          exchange: hit.entry.ex || '',
          etymologySummary: hit.entry.etym?.summary || '',
          etymologyMnemonic: hit.entry.etym?.mnemonic || '',
          cognates: Array.isArray(hit.entry.etym?.cognates) ? hit.entry.etym.cognates : [],
          examples: hit.entry.eg ? [{ en: hit.entry.eg, zh: hit.entry.eg_zh || '' }] : [],
          inBooks
        },
        canonicalWord: hit.canonicalWord,
        matchedViaLemma: hit.matchedViaLemma,
        fromOverlay: Boolean(hit.fromOverlay),
        ...(hit.overlayKind ? { overlayKind: hit.overlayKind } : {}),
        ...(hit.overlaySource ? { overlaySource: hit.overlaySource } : {}),
        ...(hit.matchedViaLemma ? { inflectedFrom: norm } : {})
      };
    }
  } catch {
    // Fall through to legacy bundle only if IDB and shards both fail
  }

  return null;
}

function buildOfflineFallbackExample(word, posStr, transStr) {
  const cleanGloss = String(transStr || '')
    .split(/\n/)[0]
    .replace(/^[a-zA-Z./]+\s+/, '')
    .split(/[;；,，]/)[0]
    .trim()
    .slice(0, 24);
  const posLower = `${posStr || ''} ${transStr || ''}`.toLowerCase();
  if (/\b(v|vt|vi)\b|\bv\./.test(posLower)) {
    return {
      en: `They tried to ${word} the issue carefully before making a decision.`,
      zh: cleanGloss
        ? `在做决定之前，他们尝试认真地「${cleanGloss}」这个问题。`
        : `在做决定之前，他们尝试认真处理「${word}」相关的问题。`
    };
  }
  if (/\b(adj|a)\b|\badj\.|\ba\./.test(posLower)) {
    return {
      en: `This approach proved to be remarkably ${word} in practice.`,
      zh: cleanGloss
        ? `这种方法在实践中证明非常「${cleanGloss}」。`
        : `这种方法在实践中表现出明显的「${word}」特征。`
    };
  }
  if (/\badv\b|\badv\./.test(posLower)) {
    return {
      en: `She explained the concept ${word} during the seminar.`,
      zh: cleanGloss
        ? `她在研讨会上「${cleanGloss}」地阐释了这个概念。`
        : `她在研讨会上以「${word}」的方式阐释了这个概念。`
    };
  }
  return {
    en: `Understanding the role of ${word} is essential in this context.`,
    zh: cleanGloss
      ? `在这个语境下，理解「${cleanGloss}」的作用非常关键。`
      : `在这个语境下，理解「${word}」的作用非常关键。`
  };
}

async function handleWordInsights(payload = {}) {
  const word = normalizeLookupEnglishPhrase(payload.word || '');
  if (!word) {
    return { word: '', phoneticUs: '', phoneticUk: '', etymology: null, cached: false };
  }
  const settings = await getSettings();
  const isMultiWordPhrase = /\s/.test(word);
  const includeEtymology = !isMultiWordPhrase && payload.includeEtymology !== false;
  const preferredProvider = payload.provider || settings.provider || 'deepseek';

  const offlineHit = await lookupOfflineEcdictWord(word, {
    includeOverlay: settings.dictOverlayWriteback === true
  });
  const offlineRec = offlineHit?.record || null;
  const canonicalWord = offlineHit?.canonicalWord || word;

  if (isMultiWordPhrase && !offlineRec) {
    return { word: '', phoneticUs: '', phoneticUk: '', etymology: null, cached: false };
  }

  const hasOfflineExample = Boolean(offlineRec?.examples?.[0]?.en);
  const offlineUs = offlineRec?.phoneticUs || offlineRec?.phonetic || '';
  const offlineUk = offlineRec?.phoneticUk || offlineRec?.phonetic || '';
  const phoneticsPromise =
    (offlineUs && hasOfflineExample) || isMultiWordPhrase
      ? Promise.resolve({
          phoneticUs: offlineUs,
          phoneticUk: offlineUk,
          quickTranslation: offlineRec?.translation?.split('\n')[0] || '',
          fullTranslation: offlineRec?.translation || '',
          enDefinition: offlineRec?.definition || '',
          posSummary: offlineRec?.pos || '',
          exampleSentence: offlineRec?.examples?.[0]?.en || '',
          exampleSentenceZh: offlineRec?.examples?.[0]?.zh || '',
          fromYoudao: false
        })
      : fetchDualPhonetics(canonicalWord).then((remote) => ({
          phoneticUs: remote.phoneticUs || offlineUs,
          phoneticUk: remote.phoneticUk || offlineUk,
          quickTranslation: offlineRec?.translation?.split('\n')[0] || remote.quickTranslation || '',
          fullTranslation: offlineRec?.translation || remote.fullTranslation || remote.quickTranslation || '',
          enDefinition: offlineRec?.definition || remote.enDefinition || '',
          posSummary: offlineRec?.pos || remote.posSummary || '',
          exampleSentence: offlineRec?.examples?.[0]?.en || remote.exampleSentence || '',
          exampleSentenceZh: offlineRec?.examples?.[0]?.zh || remote.exampleSentenceZh || '',
          fromYoudao: Boolean(remote.fromYoudao),
          _remotePhoneticUs: remote.phoneticUs || '',
          _remotePhoneticUk: remote.phoneticUk || '',
          _remoteTranslation: remote.fullTranslation || remote.quickTranslation || '',
          _remoteDefinition: remote.enDefinition || '',
          _remotePos: remote.posSummary || '',
          _remoteExampleEn: remote.exampleSentence || '',
          _remoteExampleZh: remote.exampleSentenceZh || ''
        }));

  const key = canonicalWord.toLowerCase();
  let bundledEtym = null;
  if (!isMultiWordPhrase && offlineRec && (offlineRec.etymologySummary || offlineRec.etymologyMnemonic)) {
    const fallbackMorph = analyzeOfflineEtymology(canonicalWord);
    const parsedParts = offlineRec.etymologySummary
      ? offlineRec.etymologySummary
          .split(/\s*\+\s*/)
          .filter(Boolean)
          .map((seg) => ({
            text: seg,
            kind: seg.endsWith('-') ? 'prefix' : seg.startsWith('-') ? 'suffix' : 'root',
            gloss: ''
          }))
      : [];
    const bundledCognates = Array.isArray(offlineRec.cognates) ? offlineRec.cognates.slice(0, 4) : [];
    bundledEtym = {
      parts: parsedParts.length > 0 ? parsedParts : fallbackMorph?.parts || [],
      summary: offlineRec.etymologySummary || fallbackMorph?.summary || '',
      mnemonic: offlineRec.etymologyMnemonic || fallbackMorph?.mnemonic || '',
      cognates: bundledCognates.length > 0 ? bundledCognates : fallbackMorph?.cognates || [],
      source: 'offline'
    };
  }
  const cachedEtym = isMultiWordPhrase ? null : (wordEtymologyCache.get(key) || bundledEtym || null);
  const etymologyPromise = includeEtymology
    ? cachedEtym
      ? Promise.resolve(cachedEtym)
      : fetchWordEtymology(settings, preferredProvider, canonicalWord)
    : Promise.resolve(cachedEtym || analyzeOfflineEtymology(canonicalWord));

  const [phonetics, etymology] = await Promise.all([phoneticsPromise, etymologyPromise]);
  const finalEtymology = etymology || analyzeOfflineEtymology(canonicalWord);

  let finalExampleEn = phonetics.exampleSentence || offlineRec?.examples?.[0]?.en || '';
  let finalExampleZh = phonetics.exampleSentenceZh || offlineRec?.examples?.[0]?.zh || '';
  if (finalExampleEn && !finalExampleZh) {
    try {
      finalExampleZh = await translateFreeVocabHelper(finalExampleEn, 'zh-CN');
    } catch {
      finalExampleZh = '';
    }
  }
  if (!finalExampleEn) {
    const fb = buildOfflineFallbackExample(
      canonicalWord,
      offlineRec?.pos || phonetics.posSummary,
      offlineRec?.translation || phonetics.fullTranslation || phonetics.quickTranslation
    );
    finalExampleEn = fb.en;
    finalExampleZh = fb.zh;
  }

  if (settings.dictOverlayWriteback === true) {
    const aiEtymProvider = finalEtymology?.source === 'ai' ? finalEtymology.provider : '';
    const trustedSource = aiEtymProvider || (phonetics.fromYoudao ? 'youdao' : '');
    if (trustedSource) {
      void maybeWritebackWordOverlay(settings, {
        word: canonicalWord,
        source: trustedSource,
        model: finalEtymology?.source === 'ai' ? finalEtymology.model : undefined,
        translation: phonetics._remoteTranslation || '',
        definition: phonetics._remoteDefinition || '',
        pos: phonetics._remotePos || '',
        phoneticUs: phonetics._remotePhoneticUs || '',
        phoneticUk: phonetics._remotePhoneticUk || '',
        etymology: finalEtymology?.source === 'ai' ? finalEtymology : null,
        exampleEn: phonetics._remoteExampleEn || '',
        exampleZh: phonetics._remoteExampleZh || (phonetics._remoteExampleEn ? finalExampleZh : '')
      });
    }
  }

  const dictInfo = offlineRec
    ? {
        fromOfflineDict: true,
        canonicalWord: offlineHit.canonicalWord,
        matchedViaLemma: offlineHit.matchedViaLemma,
        inflectedFrom: offlineHit.inflectedFrom,
        translation: offlineRec.translation || phonetics.fullTranslation || '',
        definition: offlineRec.definition || phonetics.enDefinition || '',
        pos: offlineRec.pos || phonetics.posSummary || '',
        tag: offlineRec.tag,
        cefr: offlineRec.cefr || '',
        collocations: offlineRec.collocations || [],
        examSenses: offlineRec.examSenses || [],
        confusables: offlineRec.confusables || [],
        usageNote: offlineRec.usageNote || '',
        collins: offlineRec.collins,
        oxford: offlineRec.oxford,
        bnc: offlineRec.bnc,
        frq: offlineRec.frq,
        exchange: offlineRec.exchange,
        inBooks: offlineRec.inBooks
      }
    : phonetics.fullTranslation || phonetics.enDefinition || phonetics.posSummary
      ? {
          fromOfflineDict: false,
          canonicalWord,
          matchedViaLemma: false,
          translation: phonetics.fullTranslation || phonetics.quickTranslation || '',
          definition: phonetics.enDefinition || '',
          pos: phonetics.posSummary || '',
          tag: '',
          cefr: '',
          collocations: [],
          examSenses: [],
          confusables: [],
          usageNote: '',
          collins: 0,
          oxford: 0,
          bnc: 0,
          frq: 0,
          exchange: '',
          inBooks: []
        }
      : undefined;

  return {
    word: canonicalWord,
    phoneticUs: phonetics.phoneticUs || offlineUs,
    phoneticUk: phonetics.phoneticUk || offlineUk,
    cefr: offlineRec?.cefr || '',
    collocations: offlineRec?.collocations || [],
    examSenses: offlineRec?.examSenses || [],
    confusables: offlineRec?.confusables || [],
    usageNote: offlineRec?.usageNote || '',
    quickTranslation: phonetics.quickTranslation || offlineRec?.translation?.split('\n')[0] || '',
    exampleSentence: finalExampleEn,
    exampleSentenceZh: finalExampleZh,
    etymology: finalEtymology,
    cached: Boolean(cachedEtym || offlineRec),
    dictInfo
  };
}

async function handleExplain(payload = {}) {
  const settings = await getSettings();
  const selectedText = String(payload.selectedText || '').trim().slice(0, 400);
  if (!selectedText) throw new Error('请先划选需要深度解析的词句');

  const side = payload.side === 'source' ? 'source' : 'target';
  const sentenceText = String(payload.sentenceText || '').trim().slice(0, 1200);
  const pairedSentenceText = String(payload.pairedSentenceText || '').trim().slice(0, 1200);
  const includeEtymology = payload.includeEtymology === true;
  const standaloneWord = payload.standaloneWord === true;

  const requestedProvider = payload.provider || settings.provider || 'deepseek';
  const resolvedLlm = pickAvailableExtensionLlm(settings, requestedProvider);
  const provider = resolvedLlm || requestedProvider;
  const useFreeDictionary = !resolvedLlm;

  const cacheKey = `${useFreeDictionary ? 'free-dict' : provider}|${side}|${includeEtymology ? 'etym1' : 'etym0'}|${standaloneWord ? 'solo' : 'ctx'}|${selectedText}|${sentenceText}|${pairedSentenceText}`;
  const cached = explainCache.get(cacheKey);
  if (cached) return { ...cached, cached: true };
  if (inFlightExplain.has(cacheKey)) return inFlightExplain.get(cacheKey);

  const task = (async () => {
    const directEnglishWord = normalizeLookupEnglishWord(selectedText);
    const directPhoneticsPromise = directEnglishWord
      ? fetchDualPhonetics(directEnglishWord)
      : Promise.resolve({ phoneticUs: '', phoneticUk: '' });

    if (useFreeDictionary) {
      const [freeRes, directPhonetics] = await Promise.all([
        explainWithFreeDictionary(selectedText, side, pairedSentenceText),
        directPhoneticsPromise
      ]);
      const lookupWord = directEnglishWord || normalizeLookupEnglishWord(freeRes.alignedSpan || freeRes.speakText || '');
      let phonetics = directPhonetics;
      if (lookupWord && !directEnglishWord) {
        phonetics = await fetchDualPhonetics(lookupWord);
      }
      const etymology =
        lookupWord && includeEtymology
          ? analyzeOfflineEtymology(lookupWord)
          : (lookupWord ? wordEtymologyCache.get(lookupWord.toLowerCase()) || null : null);

      const offlineEnrichWord =
        normalizeLookupEnglishPhrase(selectedText) ||
        lookupWord ||
        normalizeLookupEnglishPhrase(freeRes.alignedSpan || freeRes.speakText || '');
      const offlineDictHit = offlineEnrichWord
        ? await lookupOfflineEcdictWord(offlineEnrichWord, { includeOverlay: settings.dictOverlayWriteback === true })
        : null;
      const offlineRec = offlineDictHit?.record || null;

      const enriched = {
        ...freeRes,
        phoneticUs: phonetics.phoneticUs || offlineRec?.phoneticUs || freeRes.phonetic || '',
        phoneticUk: phonetics.phoneticUk || offlineRec?.phoneticUk || '',
        phonetic: freeRes.phonetic || phonetics.phoneticUs || offlineRec?.phoneticUs || phonetics.phoneticUk || '',
        cefr: offlineRec?.cefr || '',
        collocations: offlineRec?.collocations || [],
        examSenses: offlineRec?.examSenses || [],
        confusables: offlineRec?.confusables || [],
        usageNote: offlineRec?.usageNote || '',
        etymology
      };
      explainCache.set(cacheKey, enriched);
      return enriched;
    }

    const schemaLines = [
      '{',
      '  "word": "划选的词或短语",',
      standaloneWord
        ? '  "alignedSpan": "该英文单词最核心的简短中文对应义（1-4个词）",'
        : '  "alignedSpan": "必须是从对面栏对应句子(pairedSentence)中原样截取的最精确对应词或短语子串（保持大小写与原文完全一致，用于精确高亮；若实在找不到可留空）",',
      '  "phonetic": "音标或拼音（优先给出英文对应词的 IPA 音标）",',
      '  "partOfSpeech": "词性及领域标签，例如 n. 名词 · 计算机架构",',
      standaloneWord
        ? '  "contextualMeaning": "该英文单词的核心中文释义与典型使用场景（2-3句）",'
        : '  "contextualMeaning": "结合当前上下文的详细中文释义，点明为什么此处这样翻译或表达（2-3句）",',
      '  "nuance": "细微语义辨析、地道搭配或语域提示（1-2句）",',
      '  "examples": [{"en": "简洁地道的英文例句", "zh": "对应中文译文"}],',
      includeEtymology
        ? '  "speakText": "最适合朗读学习的短语（若划选为中文且有对应英文 alignedSpan，给出英文；否则给出划选内容）",'
        : '  "speakText": "最适合朗读学习的短语（若划选为中文且有对应英文 alignedSpan，给出英文；否则给出划选内容）"',
      // STRICT ZERO-TOKEN GUARD: Only emit etymology schema lines when user actually expanded etymology!
      ...(includeEtymology
        ? [
            '  "etymology": {"parts": [{"text": "sub-", "kind": "prefix", "gloss": "向下/基础"}, {"text": "stant", "kind": "root", "gloss": "站立"}], "mnemonic": "不超过45字的一句话词根助记", "cognates": [{"word": "substance", "gloss": "实质"}, {"word": "constant", "gloss": "恒定的"}]}'
          ]
        : []),
      '}'
    ];

    const prompt = {
      system: [
        standaloneWord
          ? '你是一位资深双语语言学专家。用户点击了一个同根词进行延伸精读，请给出精准实用的独立词条精讲，并严格只输出一个合法 JSON 对象（禁止任何 Markdown 围栏或多余文字）：'
          : '你是一位资深双语语言学与翻译精讲专家。用户正在左右双语对照阅读文档，并在其中一栏划选了一个词或短语。请结合当前句子与对面栏对应的句子，给出精准、深刻、实用的语境精讲，并严格只输出一个合法 JSON 对象（禁止任何 Markdown 围栏或多余文字）：',
        ...schemaLines
      ].join('\n'),
      user: standaloneWord
        ? JSON.stringify({ word: selectedText, mode: 'cognate_jump' })
        : JSON.stringify({
            selectedText,
            selectedSide: side === 'target' ? '译文栏（右侧）' : '原文栏（左侧）',
            currentSentence: sentenceText,
            pairedSentence: pairedSentenceText
          }),
      resolvedTarget: 'zh-CN'
    };

    const [comp, directPhonetics] = await Promise.all([
      runExtensionLlmRaw(settings, provider, prompt),
      directPhoneticsPromise
    ]);
    const parsed = extractJsonObjectFromText(comp.text) || {};
    const alignedSpan = typeof parsed.alignedSpan === 'string' ? parsed.alignedSpan.trim() : '';
    const speakText =
      typeof parsed.speakText === 'string' && parsed.speakText.trim()
        ? parsed.speakText.trim()
        : alignedSpan || selectedText;
    const rawExamples = Array.isArray(parsed.examples) ? parsed.examples : [];
    const examples = rawExamples
      .slice(0, 2)
      .map((ex) => ({
        en: typeof ex?.en === 'string' ? ex.en.trim() : '',
        zh: typeof ex?.zh === 'string' ? ex.zh.trim() : ''
      }))
      .filter((ex) => ex.en || ex.zh);

    const lookupWord =
      directEnglishWord ||
      normalizeLookupEnglishWord(alignedSpan) ||
      normalizeLookupEnglishWord(speakText);
    let phonetics = directPhonetics;
    if (lookupWord && !directEnglishWord) {
      phonetics = await fetchDualPhonetics(lookupWord);
    }

    let etymology = null;
    if (lookupWord) {
      if (includeEtymology) {
        etymology =
          sanitizeEtymologyPayload(parsed.etymology, lookupWord, 'ai') ||
          wordEtymologyCache.get(lookupWord.toLowerCase()) ||
          null;
        if (etymology) {
          wordEtymologyCache.set(lookupWord.toLowerCase(), etymology);
        }
      } else {
        etymology = wordEtymologyCache.get(lookupWord.toLowerCase()) || null;
      }
    }

    const offlinePhraseKey =
      normalizeLookupEnglishPhrase(selectedText) ||
      lookupWord ||
      normalizeLookupEnglishPhrase(alignedSpan) ||
      normalizeLookupEnglishPhrase(speakText);
    const offlineLlmHit = offlinePhraseKey
      ? await lookupOfflineEcdictWord(offlinePhraseKey, { includeOverlay: settings.dictOverlayWriteback === true })
      : null;
    const offlineLlmRec = offlineLlmHit?.record || null;

    const llmPhonetic = typeof parsed.phonetic === 'string' ? parsed.phonetic.trim() : '';
    const result = {
      word: typeof parsed.word === 'string' && parsed.word.trim() ? parsed.word.trim() : selectedText,
      alignedSpan,
      phonetic: llmPhonetic || phonetics.phoneticUs || offlineLlmRec?.phoneticUs || phonetics.phoneticUk || '',
      phoneticUs: phonetics.phoneticUs || offlineLlmRec?.phoneticUs || '',
      phoneticUk: phonetics.phoneticUk || offlineLlmRec?.phoneticUk || '',
      cefr: offlineLlmRec?.cefr || '',
      collocations: offlineLlmRec?.collocations || [],
      examSenses: offlineLlmRec?.examSenses || [],
      confusables: offlineLlmRec?.confusables || [],
      usageNote: offlineLlmRec?.usageNote || '',
      etymology,
      partOfSpeech: typeof parsed.partOfSpeech === 'string' ? parsed.partOfSpeech.trim() : '',
      contextualMeaning:
        typeof parsed.contextualMeaning === 'string' && parsed.contextualMeaning.trim()
          ? parsed.contextualMeaning.trim()
          : comp.text.slice(0, 360),
      nuance: typeof parsed.nuance === 'string' ? parsed.nuance.trim() : '',
      examples,
      speakText,
      speakLang: detectLanguageCode(speakText),
      provider,
      model: comp.model,
      cached: false
    };
    explainCache.set(cacheKey, result);
    return result;
  })();

  inFlightExplain.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightExplain.delete(cacheKey);
  }
}
