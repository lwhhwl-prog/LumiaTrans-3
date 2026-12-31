---
name: local-doc-pdf-pipeline
description: Implement 100% local, zero-upload PDF, DOCX, EPUB, Web Article, and Markdown+KaTeX parsing, scanned-PDF OCR, viewport-first priority translation acceleration, document-scoped bookshelf state, and lossless layout-preserved export.
---

# 纯本地离线文档、PDF.js v6+ 与高速双语精读管线 Skill（v3.2.1）

## 适用场景
- 浏览器端纯离线解析 **PDF、Word (`.docx`)、EPUB (`.epub`)、Markdown（含 LaTeX/KaTeX 公式与表格）、TXT**，以及通过后端安全代理抓取**网页长文**。
- 构建高性能双语对照精读工作台（含扫描版 PDF OCR、本地书架、译文修订与原版面无损离线导出）。

---

## 一、必避的 5 个 PDF.js v5/v6+ 致命坑

### 1. Worker 转移导致 `detached ArrayBuffer`（100% 必现崩溃）
- **根因**：调用 `pdfjs.getDocument({ data: new Uint8Array(buffer) })` 时，PDF.js 会将 `data.buffer` 通过 Transferable 转移给 Web Worker，原 `buffer` 瞬间分离（`byteLength === 0`）。
- **铁律**：保留一份 `sourceBufferCopy = buffer.slice(0)` 用于后续渲染、OCR 与离线导出；传给 `pdfjs.getDocument` 的必须是另一份独立副本 `new Uint8Array(sourceBufferCopy.slice(0))`。

### 2. `pdfjs-dist` v6 现代构建在 Chrome ≤ 144 / Safari 崩溃
- **根因**：默认入口直接调用 `Map.prototype.getOrInsertComputed`、`Math.sumPrecise`、`Uint8Array.fromBase64` 等 ES2026 API 且无垫片。
- **铁律**：Web 统一引入 `pdfjs-dist/legacy/build/pdf.mjs` 与 `pdfjs-dist/legacy/build/pdf.worker.min.mjs?url`（同步配置 `vite.config.ts` 的 `optimizeDeps.include`）；Chrome 扩展同步复制 `legacy/build` 至 `vendor/`。

### 3. 中文 / CJK PDF 乱码与标准字体报错
- 统一封装 `buildPdfDocumentOptions(pdfjs, buffer, { disableFontFace })`：开启 `useSystemFonts: true`，本地离线托管 `cMapUrl`（`cMapPacked: true`）与 `standardFontDataUrl`（Web 通过 Express + Vite `closeBundle` 分发；扩展通过 `chrome.runtime.getURL('vendor/pdfjs/...')` 加载）。

### 4. 资源释放 API 变更与失败单例永久卡死
- `pdfjs-dist@6.5+` 中释放资源必须调用 `await loadingTask.destroy().catch(() => {})`（不要调 `pdf.destroy()`）。
- 懒加载单例 `pdfjsLoaderPromise` 必须在 `.catch()` 中置 `null`，防止一次网络抖动导致页面永久无法导入 PDF。

### 5. 双栏学术论文串行与用户友好错误映射
- 先过滤页眉/页脚，通过水平投影直方图检测双栏中缝（Gutter），按「跨栏标题/摘要 → 左栏 → 右栏」重排并记录 `pdfBoxes` 坐标框；统一将加密/损坏/纯图片扫描件映射为清晰中文提示，并自动标记 `scannedPages` 引导一键 OCR。

---

## 二、大文档高速翻译加速与富媒体管线

1. **视口优先并发队列（`PriorityTranslationQueue`）**：
   - `P0` 当前可视区段落最高优先 → `P1` 视口下方 3 段前瞻预取 → `P2` 后台全文批译（免费通道并发 4 / 大模型并发 3）。
   - 切换文档、语言或引擎时递增 `docRunSeqRef`，立刻清空旧队列并 `abort()` 所有在途请求。
2. **三层零冗余缓存（省 Token + 毫秒级命中）**：
   - **L1 句级内存记忆（`SentenceTranslationMemory`）**：跨段落复用重复术语/标题译文；
   - **L2 批内去重（`deduplicateBatchItems`）**：单次 batch 仅发唯一句，回来按映射展开；
   - **L3 IndexedDB 文档级持久化**：保存译文、手工修订原文备份（支持一键还原）与扫描页 OCR 缓存（二次打开 0 Token 复用）。
3. **行内公式与代码占位保护**：
   - 翻译前通过 `protectInlineMarkdown` 将 `$...$`、`$$...$$`、行内代码与链接替换为不可变占位符，译后经 `restoreInlineMarkdown` 精准还原，避免模型改坏公式和语法。
4. **EPUB、网页抓取与离线保排版导出**：
   - 网页抓取路由必须经 `assertSafeExternalUrl` 做 SSRF 防护，并支持外链图片离线内嵌；
   - 导出支持：DOCX 原地 XML 无损回写（保插图/表格/页眉页脚/脚注）、PDF 原版面绝对坐标叠加直出与矢量打印、离线单文件 HTML（内嵌原图与 KaTeX CSS）及 Markdown/TXT。

---

## 三、文档工作台体验与状态隔离铁律

1. **文档级语言与引擎完全解耦**：
   - 文档阅读器必须维护独立的 `docSourceLang`、`docTargetLang`、`docProvider`（仅在 `!doc` 空态时从全局设置初始化），绝不反向覆盖页面顶部的划词翻译配置。
   - 工具栏显示 `自动(英) → 中` 静态方向箭头，禁止提供会把英文 PDF 变成「中译英」并清空译文的互换按钮。
2. **本地书架与文档生命周期闭环**：
   - 空态拖放区下方直接展示「最近阅读 · 本地书架」卡片，无需先开文档才能进书架；
   - 自动保存必须保留原始 `createdAt`（用 ref 持有，切勿每次覆盖为 `Date.now()`），重开时恢复该文档保存的 `targetLang` 与 `provider`；
   - 已加载文档提供一键「关闭文档」按钮，触发完整 `AbortController` 清理并回到导入与书架页；
   - 翻译达 `100%` 后显示不可点击的绿色 `已完成 100%` 徽标，并在 `⋯` 菜单提供显式的「重新翻译全文」。

---

## 四、必备自动化测试清单
- 真实多页 PDF / DOCX / EPUB 二进制字节流端到端测试：验证解析文本、原 `ArrayBuffer` 未分离、二次解析可用、损坏/空白扫描件中文报错；
- 校验 `PriorityTranslationQueue`、句级记忆与批内去重逻辑；
- 校验 DOCX/Markdown/HTML 导出完整性及扩展 `vendor/pdf.worker.min.mjs` 垫片与 `UniGB-UCS2-H.bcmap` 存在性。
