import { describe, it, expect } from 'vitest';
import {
  normalizeDomainPattern,
  sanitizeSiteRules,
  matchSiteRule,
  upsertSiteRule,
  removeSiteRule,
  type SiteRule,
} from '../src/shared/siteRules/index';

describe('Per-domain site rules engine', () => {
  it('normalizes URLs, subdomains, wildcards, and rejects invalid patterns', () => {
    expect(normalizeDomainPattern('https://Docs.GitHub.com/en/get-started')).toBe('docs.github.com');
    expect(normalizeDomainPattern('*.Notion.so/workspace')).toBe('*.notion.so');
    expect(normalizeDomainPattern('.example.org')).toBe('*.example.org');
    expect(normalizeDomainPattern('invalid_host')).toBeNull();
    expect(normalizeDomainPattern('')).toBeNull();
  });

  it('matches exact host before wildcard and longer wildcard before shorter wildcard', () => {
    const rules: SiteRule[] = [
      {
        pattern: '*.github.com',
        disableSelection: false,
        disableVocabHighlight: true,
        autoFullPageTranslate: false,
      },
      {
        pattern: 'gist.github.com',
        disableSelection: true,
        disableVocabHighlight: true,
        autoFullPageTranslate: false,
      },
      {
        pattern: '*.docs.example.com',
        disableSelection: false,
        disableVocabHighlight: false,
        autoFullPageTranslate: true,
      },
      {
        pattern: '*.example.com',
        disableSelection: true,
        disableVocabHighlight: false,
        autoFullPageTranslate: false,
      },
    ];

    const exact = matchSiteRule('gist.github.com', rules);
    expect(exact?.pattern).toBe('gist.github.com');
    expect(exact?.disableSelection).toBe(true);

    const wild = matchSiteRule('api.github.com', rules);
    expect(wild?.pattern).toBe('*.github.com');
    expect(wild?.disableSelection).toBe(false);
    expect(wild?.disableVocabHighlight).toBe(true);

    const specificWild = matchSiteRule('en.docs.example.com', rules);
    expect(specificWild?.pattern).toBe('*.docs.example.com');
    expect(specificWild?.autoFullPageTranslate).toBe(true);

    expect(matchSiteRule('openai.com', rules)).toBeNull();
  });

  it('upserts, deduplicates, auto-prunes all-false rules, and removes rules', () => {
    let rules = upsertSiteRule([], 'https://github.com/org/repo', {
      disableVocabHighlight: true,
    });
    expect(rules).toHaveLength(1);
    expect(rules[0].pattern).toBe('github.com');

    rules = upsertSiteRule(rules, 'github.com', { disableSelection: true });
    expect(rules).toHaveLength(1);
    expect(rules[0].disableSelection).toBe(true);
    expect(rules[0].disableVocabHighlight).toBe(true);

    // Turning off all flags prunes the rule cleanly
    rules = upsertSiteRule(rules, 'github.com', {
      disableSelection: false,
      disableVocabHighlight: false,
      autoFullPageTranslate: false,
    });
    expect(rules).toHaveLength(0);

    const sanitized = sanitizeSiteRules([
      { pattern: 'GitHub.com', disableSelection: true },
      { pattern: 'github.com', disableVocabHighlight: true },
      { pattern: 'not a host', disableSelection: true },
    ]);
    expect(sanitized).toHaveLength(1);
    expect(removeSiteRule(sanitized, 'github.com')).toHaveLength(0);
  });
});
