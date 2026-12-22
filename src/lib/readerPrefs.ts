export type ReaderTheme = 'auto' | 'paper' | 'sepia' | 'dark';
export type ReaderLayout = 'split' | 'interleaved' | 'target-only' | 'source-only';
export type ReaderFontSize = 'sm' | 'md' | 'lg';
export type ReaderLineHeight = 'compact' | 'comfortable' | 'relaxed';
export type PdfEyeFilter = 'none' | 'warm' | 'dark';

export interface ReaderAppearancePrefs {
  theme: ReaderTheme;
  layout: ReaderLayout;
  fontSize: ReaderFontSize;
  lineHeight: ReaderLineHeight;
  serifSource: boolean;
  pdfEyeFilter: PdfEyeFilter;
  dblClickEdit: boolean;
}

export const DEFAULT_READER_PREFS: ReaderAppearancePrefs = {
  theme: 'auto',
  layout: 'split',
  fontSize: 'md',
  lineHeight: 'comfortable',
  serifSource: false,
  pdfEyeFilter: 'none',
  dblClickEdit: false,
};

const STORAGE_KEY = 'lumina_reader_appearance_v1';

export function loadReaderPrefs(): ReaderAppearancePrefs {
  if (typeof window === 'undefined') return { ...DEFAULT_READER_PREFS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_READER_PREFS };
    const parsed = JSON.parse(raw) as Partial<ReaderAppearancePrefs>;
    return {
      theme:
        parsed.theme === 'paper' || parsed.theme === 'sepia' || parsed.theme === 'dark' || parsed.theme === 'auto'
          ? parsed.theme
          : DEFAULT_READER_PREFS.theme,
      layout:
        parsed.layout === 'split' ||
        parsed.layout === 'interleaved' ||
        parsed.layout === 'target-only' ||
        parsed.layout === 'source-only'
          ? parsed.layout
          : DEFAULT_READER_PREFS.layout,
      fontSize:
        parsed.fontSize === 'sm' || parsed.fontSize === 'md' || parsed.fontSize === 'lg'
          ? parsed.fontSize
          : DEFAULT_READER_PREFS.fontSize,
      lineHeight:
        parsed.lineHeight === 'compact' ||
        parsed.lineHeight === 'comfortable' ||
        parsed.lineHeight === 'relaxed'
          ? parsed.lineHeight
          : DEFAULT_READER_PREFS.lineHeight,
      serifSource: typeof parsed.serifSource === 'boolean' ? parsed.serifSource : DEFAULT_READER_PREFS.serifSource,
      pdfEyeFilter:
        parsed.pdfEyeFilter === 'none' || parsed.pdfEyeFilter === 'warm' || parsed.pdfEyeFilter === 'dark'
          ? parsed.pdfEyeFilter
          : DEFAULT_READER_PREFS.pdfEyeFilter,
      dblClickEdit:
        typeof parsed.dblClickEdit === 'boolean' ? parsed.dblClickEdit : DEFAULT_READER_PREFS.dblClickEdit,
    };
  } catch {
    return { ...DEFAULT_READER_PREFS };
  }
}

export function saveReaderPrefs(prefs: ReaderAppearancePrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

export function getReaderFontSizePx(size: ReaderFontSize): string {
  if (size === 'sm') return '13.5px';
  if (size === 'lg') return '16.5px';
  return '15px';
}

export function getReaderLineHeightVal(lh: ReaderLineHeight): string {
  if (lh === 'compact') return '1.66';
  if (lh === 'relaxed') return '2.04';
  return '1.84';
}
