/**
 * Lumina Translate v2.2 — Shared Core Bundle Entry
 * Bundled via esbuild to `chrome-extension/lumina-core.js` so Background SW, Content Script,
 * Vocab Workbench, Document Reader, Popup, and Options share the exact same tested TypeScript
 * FSRS, Lemmatizer, 2-Column PDF Parser, SSE Streaming Parser, IndexedDB v2 DAO,
 * 7-Language Engine, Provider Circuit Breaker, Article Parser, and Site Rules Engine.
 */

import { LUMINA_VERSION } from './version';
import * as fsrs from './fsrs/index';
import * as lemma from './lemma/index';
import * as pdfLayout from './pdf/columnLayout';
import * as streaming from './streaming/sseParser';
import * as db from './db/luminaDb';
import * as markdown from './markdown/index';
import * as exporter from './export/index';
import * as earTraining from './earTraining/index';
import * as lookupHistory from './lookupHistory';
import * as defaultFavorite from './defaultFavorite';
import * as languages from './languages/index';
import * as resilience from './resilience/circuitBreaker';
import * as siteRules from './siteRules/index';
import * as epubAndArticle from './doc/epubAndArticle';
import * as omml from './doc/ommlToLatex';
import * as readerEnhancements from './doc/readerEnhancements';
import * as docAccel from './doc/translationAcceleration';

export const LuminaCore = {
  version: LUMINA_VERSION,
  fsrs,
  lemma,
  pdfLayout,
  streaming,
  db,
  markdown,
  exporter,
  earTraining,
  lookupHistory,
  defaultFavorite,
  languages,
  resilience,
  siteRules,
  epubAndArticle,
  omml,
  readerEnhancements,
  docAccel,
};

if (typeof globalThis !== 'undefined') {
  (globalThis as Record<string, unknown>).LuminaCore = LuminaCore;
}
