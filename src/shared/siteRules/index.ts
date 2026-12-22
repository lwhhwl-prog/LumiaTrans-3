/**
 * Lumina Translate — Shared Per-Domain Site Rules Engine
 * Controls per-domain selection disablement, vocabulary highlight disablement,
 * and automatic immersive full-page bilingual translation across Chrome Extension & Web settings.
 */

export interface SiteRule {
  pattern: string;
  disableSelection: boolean;
  disableVocabHighlight: boolean;
  autoFullPageTranslate: boolean;
  note?: string;
}

export const RECOMMENDED_SITE_RULE_PRESETS: SiteRule[] = [
  {
    pattern: 'github.com',
    disableSelection: false,
    disableVocabHighlight: true,
    autoFullPageTranslate: false,
    note: '代码仓库避免生词虚线干扰阅读代码',
  },
  {
    pattern: 'docs.google.com',
    disableSelection: true,
    disableVocabHighlight: true,
    autoFullPageTranslate: false,
    note: '在线文档编辑区防划词误触',
  },
  {
    pattern: '*.notion.so',
    disableSelection: false,
    disableVocabHighlight: true,
    autoFullPageTranslate: false,
    note: 'Notion 笔记区关闭生词高亮',
  },
  {
    pattern: 'figma.com',
    disableSelection: true,
    disableVocabHighlight: true,
    autoFullPageTranslate: false,
    note: '设计画布完全静默',
  },
];

/**
 * Normalizes a user-supplied URL or domain pattern to lowercase hostname or `*.hostname`.
 * Returns null if the pattern is empty or contains invalid characters.
 */
export function normalizeDomainPattern(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;

  // Strip protocol if user pasted a full URL
  if (/^https?:\/\//i.test(cleaned)) {
    try {
      cleaned = new URL(cleaned).hostname.toLowerCase();
    } catch {
      return null;
    }
  } else {
    // Strip path/query/hash/port
    cleaned = cleaned.replace(/[/?#].*$/, '').replace(/:\d+$/, '');
  }

  cleaned = cleaned.replace(/^\.+/, (m) => (m.length > 0 ? '*.' : '')).replace(/\.+$/, '');
  if (cleaned.startsWith('*.')) {
    const rest = cleaned.slice(2);
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(rest)) {
      return null;
    }
    return `*.${rest}`;
  }

  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function sanitizeSiteRules(raw: unknown): SiteRule[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SiteRule[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const pattern = normalizeDomainPattern(obj.pattern);
    if (!pattern || seen.has(pattern)) continue;
    seen.add(pattern);
    out.push({
      pattern,
      disableSelection: Boolean(obj.disableSelection),
      disableVocabHighlight: Boolean(obj.disableVocabHighlight),
      autoFullPageTranslate: Boolean(obj.autoFullPageTranslate),
      ...(typeof obj.note === 'string' && obj.note.trim() ? { note: obj.note.trim().slice(0, 80) } : {}),
    });
  }
  return out;
}

/**
 * Matches a hostname against site rules with deterministic precedence:
 * 1. Exact domain match (`docs.github.com`)
 * 2. Longest wildcard subdomain match (`*.github.com` matches `docs.github.com` and `github.com`)
 */
export function matchSiteRule(rawHostname: string, rules: SiteRule[]): SiteRule | null {
  const host = String(rawHostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (!host || !Array.isArray(rules) || rules.length === 0) return null;

  let bestWildcard: SiteRule | null = null;
  for (const rule of rules) {
    const pat = normalizeDomainPattern(rule.pattern);
    if (!pat) continue;
    if (pat === host) {
      return rule;
    }
    if (pat.startsWith('*.')) {
      const base = pat.slice(2);
      if (host === base || host.endsWith(`.${base}`)) {
        if (!bestWildcard || pat.length > bestWildcard.pattern.length) {
          bestWildcard = rule;
        }
      }
    }
  }
  return bestWildcard;
}

export function upsertSiteRule(
  rules: SiteRule[],
  rawPattern: string,
  patch: Partial<Omit<SiteRule, 'pattern'>>,
): SiteRule[] {
  const pattern = normalizeDomainPattern(rawPattern);
  if (!pattern) return sanitizeSiteRules(rules);
  const current = sanitizeSiteRules(rules);
  const idx = current.findIndex((r) => r.pattern === pattern);
  if (idx >= 0) {
    const updated: SiteRule = { ...current[idx], ...patch, pattern };
    // Remove rule if all switches are turned off
    if (!updated.disableSelection && !updated.disableVocabHighlight && !updated.autoFullPageTranslate) {
      return current.filter((_, i) => i !== idx);
    }
    return current.map((r, i) => (i === idx ? updated : r));
  }
  const created: SiteRule = {
    pattern,
    disableSelection: Boolean(patch.disableSelection),
    disableVocabHighlight: Boolean(patch.disableVocabHighlight),
    autoFullPageTranslate: Boolean(patch.autoFullPageTranslate),
    ...(patch.note ? { note: patch.note.slice(0, 80) } : {}),
  };
  if (!created.disableSelection && !created.disableVocabHighlight && !created.autoFullPageTranslate) {
    return current;
  }
  return [created, ...current];
}

export function removeSiteRule(rules: SiteRule[], rawPattern: string): SiteRule[] {
  const pattern = normalizeDomainPattern(rawPattern);
  if (!pattern) return sanitizeSiteRules(rules);
  return sanitizeSiteRules(rules).filter((r) => r.pattern !== pattern);
}
