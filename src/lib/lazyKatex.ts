/**
 * On-demand lazy loader for KaTeX JS + stylesheet so pages without LaTeX math
 * do not parse or download ~280 KB of KaTeX assets during initial startup.
 */

type KatexModule = typeof import('katex').default;

let cachedKatex: KatexModule | null = null;
let katexPromise: Promise<KatexModule> | null = null;

export function getLoadedKatex(): KatexModule | null {
  return cachedKatex;
}

export async function loadKatex(): Promise<KatexModule> {
  if (cachedKatex) return cachedKatex;
  if (!katexPromise) {
    katexPromise = Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
    ]).then(([mod]) => {
      cachedKatex = mod.default;
      return cachedKatex;
    });
  }
  return katexPromise;
}
