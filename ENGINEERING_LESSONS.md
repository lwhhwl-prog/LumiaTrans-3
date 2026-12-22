# Global Engineering Lessons & Permanent Regression Guardrails

## Lesson 01 — ZIP Archive Extraction Errors (`zip压缩包解压出错`)

### Symptoms
Users downloading an exported Chrome extension `.zip` encounter extraction failures on **macOS Archive Utility** (Error 1 / Error 22 / Error 79), **Windows Explorer**, or strict archivers, even when naive JSZip unit tests pass.

### Root Causes Identified
1. **JSZip Non-Standard Header Metadata**:
   - JSZip defaults to writing `versionNeeded = 10` (`1.0`) on `DEFLATE` (`method = 8`) entries, violating PKWARE APPNOTE Section 4.4.3.2 (which strictly requires `versionNeeded >= 20` / `2.0`).
   - Passing `platform: 'UNIX'` causes JSZip to emit mixed Unix external attributes (`0o10177200020` on auto-created folders and `0o20155000000` on files) that macOS `BOMArchiveHelper` / Archive Utility and Windows Explorer frequently reject.
2. **Reverse-Proxy / Iframe Binary Transfer Corruption**:
   - Returning raw binary `application/zip` from Express behind reverse proxies without explicit `Content-Encoding: identity` and `X-Content-Type-Options: nosniff` can allow intermediate compression or error-HTML substitution to corrupt the downloaded bytes.
3. **Unverified Client-Side Blob Save**:
   - Saving `await res.arrayBuffer()` directly into a `.zip` download without validating `PK\x03\x04` header magic, `PK\x05\x06` End-of-Central-Directory trailer, exact byte length, and full-archive CRC-32 lets corrupted downloads reach the user's disk silently.

### Mandatory Permanent Engineering Standard
1. **Use `src/lib/standardZip.ts` (Pure PKWARE APPNOTE 6.3.x Builder)** — NEVER use `JSZip.generateAsync({ platform: 'UNIX' })` for user-downloaded ZIPs:
   - `versionMadeBy = 0x0014` (2.0 MS-DOS/FAT — universally accepted on macOS, Windows, Linux).
   - `versionNeeded = 20` (`2.0`) for `DEFLATE` (`method = 8`), `10` (`1.0`) for `STORE` (`method = 0`).
   - `generalPurposeBitFlag = 0x0800` (UTF-8 filenames, NO bit-3 data descriptors).
   - `STORE` (`method = 0`) for already-compressed binaries (`.gz`, `.png`, `.jpg`, `.webp`, `.woff2`) and explicit directory entries (`externalAttr = 0x10`); `externalAttr = 0x20` for regular files.
   - Pre-compress static files once in memory (`prepareZipEntry`) so per-request ZIP assembly runs in `< 1ms`.
2. **Hardened Server & Client Download Protocol**:
   - Server sets `Content-Type: application/zip`, `Content-Encoding: identity`, `X-Content-Type-Options: nosniff`, `X-Lumina-Zip-Size`, and `X-Lumina-Zip-Crc32`.
   - Server also exposes `?encoding=base64` (pure ASCII JSON) as an automatic proxy-corruption fallback.
   - Client verifies `PK\x03\x04` header, `PK\x05\x06` EOCD trailer, exact byte count, and IEEE CRC-32 BEFORE triggering `<a download>`. If binary transfer fails any check, client automatically retries via `?encoding=base64` and re-verifies before saving.
3. **Mandatory Release Gate**:
   - Every ZIP change MUST pass: `unzip -t`, full `unzip -q` extraction to a temp directory, `python3 zipfile.testzip()`, `zipinfo` header audit (`version needed = 2.0` on DEFLATE, `MS-DOS` made-by), AND byte-for-byte verification of extracted files.

---

## Lesson 02 — High-Frequency UI & Large-Document 120fps Discipline
1. **Never store pointer-hover IDs in parent React state** over lists of 50+ elements (e.g., bilingual document sentences). Use delegated DOM class toggling for 0-re-render hover and `React.memo` row isolation.
2. **Never statically import multi-hundred-KB parsers (`pdfjs-dist`, `jszip`, `katex`) into the initial entry bundle.** Dynamically import them strictly on demand when a user drops a `.pdf`, `.docx`, `.epub`, or renders formulas.
3. **Never call `getBoundingClientRect()` on every `pointermove` frame.** Cache layout geometry on `pointerenter`/`resize` and mutate CSS variables or `translate3d` inside a single coalesced `requestAnimationFrame`.
4. **Always defer offscreen data fetches** (such as source code inspectors) using `IntersectionObserver` and apply `content-visibility: auto` to below-the-fold sections.
5. **Accelerate repeated work with layered caches & priority queues**:
   - Viewport-first `PriorityTranslationQueue` (P0 visible paragraphs → P1 look-ahead prefetch → P2 full document).
   - Shared `SentenceTranslationMemory` (bounded LRU) + intra-batch deduplication (`deduplicateBatchItems`) + server-side in-flight request deduplication (`inFlightMap`) so identical requests never double-bill or stall.

---

## Lesson 03 — Automatic Sub-Version Incrementing (Starting at `3.1.1`)
1. **Single Source of Truth**: `src/shared/version.ts` (`LUMINA_VERSION`) is the canonical version across Web Studio, Express API, Shared Core, Chrome Extension `manifest.json`, extension HTML badges (`popup.html`, `options.html`, `reader.html`), `chrome-extension/README.md`, `reusable-skills/README.md`, and `package.json`.
2. **Mandatory Auto-Bump on Subsequent Modifications**: Starting after `3.1.1`, every subsequent code modification turn MUST automatically increment the patch sub-version (`3.1.1` → `3.1.2` → `3.1.3` …) by running `npm run version:bump` before building/packing, unless the user explicitly specifies a target version number.

---

## Lesson 04 — Interactive Drag, Keyboard Scoping & Focus Safety
1. **Draggable Headers Must Never Hijack Native Form Controls**:
   - Every draggable popover/window header (`CrystalPopover`, `ReaderExplainCard`, Chrome Extension Shadow DOM card) MUST exclude `button, a, select, option, input, textarea, [role="menu"]` in its `pointerdown` handler, AND wrap native `<select>` clusters with `onPointerDown={(e) => e.stopPropagation()}`.
2. **Never Scramble Toolbar Button Order on Click (Anti-MRU Reordering)**:
   - Auto-promoting clicked translation engines to slot #1 destroys spatial muscle memory and breaks fixed keyboard shortcuts (`1–7`). Keep engine order stable; highlight the active slot (or show the active overflow engine name on the `更多` trigger) without mutating slot positions.
3. **Modal-Aware & Viewport-Scoped Global Shortcuts**:
   - Every foreground overlay/modal (`CrystalPopover`, `VocabStudyWorkbench`, `OfflineExportModal`) MUST carry `data-lumina-modal="1"`.
   - Embedded workbenches (e.g., `DocumentReader`) MUST yield `Escape` and all reading hotkeys (`/`, `F`, `[`, `?`, `J/K`, `Space`, `E`) whenever `[data-lumina-modal="1"]` is mounted, and only capture shortcuts when in Zen/Floating mode, focused inside the panel, or spanning the viewport center.
   - Clicking outside a floating explain card must dismiss it; clicking blank non-sentence area in a reading deck must clear `activeSids` so arrow keys and `Space` immediately return to native page scrolling.
4. **Study/Quiz Input Blur & Accidental Exit Guard**:
   - After checking or revealing an answer in spelling/cloze study modes, immediately call `.blur()` on the text input and exclude `disabled`/`readOnly` inputs from `inInput` checks so `1–4`, `Space`, `Enter`, and `R` work on the very next keystroke.
   - During active study sessions (`phase === 'studying'`), guard `Escape` and back-navigation with an inline double-`Esc` confirmation bar rather than discarding the session on a single accidental keypress.
5. **Sticky Navbar Anchor Offset & Focused Top Bar**:
   - Every anchored `<section id="...">` (including Suspense fallbacks) MUST include `scroll-mt-20` so sticky headers never cover section titles.
   - Keep global top navbars focused on primary user actions; move developer/engineering downloads (like Skill kits) to the source/developer section.

---

## Lesson 05 — Module State Isolation & Honest UI Controls
1. **Decouple Independent Workbenches from Global Config**:
   - Opening a document in `DocumentReader` or switching its target language/engine MUST NOT mutate global `SelectionStage` / `CrystalPopover` config. Seed document-scoped state from global config only when no document is open.
2. **Never Lock `sourceLang` When Swapping from `auto`**:
   - Swapping translation direction when `sourceLang === 'auto'` MUST preserve `sourceLang = 'auto'` and only flip `targetLang` (never hard-lock `sourceLang` to `zh-CN`, which silently breaks subsequent English/Japanese selections).
   - Fixed-source document readers should show `自动(英) → 中` with a static arrow instead of a destructive swap button.
3. **Honest Progress Indicators & Complete Document Lifecycle**:
   - Once translation reaches `100%`, replace the clickable primary CTA with a calm non-interactive `已完成 100%` badge and place explicit「重新翻译全文」in the overflow menu.
   - Always surface recent local bookshelf items directly on the empty-state dropzone, preserve original `createdAt` on autosave, restore saved `targetLang`/`provider` when reopening from bookshelf, and provide a direct「关闭文档」action that aborts all in-flight fetches/OCR.
   - Free-paste text areas MUST provide both a direct「翻译当前文本」button and `Ctrl/Cmd + Enter` submission (translating the active selection if present, otherwise the full pasted text).

---

## Lesson 06 — True 7-Language Multilingual Pipeline & Security Hardening
1. **End-to-End 7-Language Preservation (`zh-CN`, `en-US`, `en-GB`, `ja-JP`, `ko-KR`, `fr-FR`, `de-DE`, `es-ES`)**:
   - Client TTS hooks and Chrome extension popups MUST forward any explicit non-empty locale (`ja-JP`, `ko-KR`, `fr-FR`, `de-DE`, `es-ES`) to `/api/tts` and browser `SpeechSynthesis`.
   - Browser `SpeechSynthesis` voice matching MUST use `lowerLocale.split('-')[0]` (exact locale → language prefix) instead of hardcoding `zh` vs `en`, so non-Chinese languages are never misread with an English voice.
2. **SSRF Protection & Bounded External Fetches**:
   - Every backend route fetching a user-provided URL (custom OpenAI endpoints, web article extractors, image proxies) MUST validate targets with `assertSafeExternalUrl` (blocking localhost, RFC1918 private ranges, IPv6 ULA/loopback, link-local/cloud metadata IPs, and unsafe redirect hops) with explicit timeouts and byte caps.
3. **Local Persistence & Single-Machine Resilience**:
   - SQLite databases use WAL mode with safe `PRAGMA wal_checkpoint(TRUNCATE)` on graceful shutdown (`SIGINT`/`SIGTERM`), idempotent `close()`, and bounded LRU/in-flight maps to guarantee flat memory under load.
