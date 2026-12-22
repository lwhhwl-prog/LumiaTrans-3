---
name: chrome-mv3-dual-runtime
description: Build and ship a Web Studio + Chrome Manifest V3 extension from a single shared TypeScript core, with zero-corruption PKWARE ZIP packaging, sharded IndexedDB offline data, unified version bumping, and MV3 DNR/Offscreen UX patterns.
---

# Chrome MV3 + Web Studio 双端同源与零损坏打包 Skill（v3.1.9）

## 适用场景
- 在 AI Studio 中同时维护 **Web 在线演示/工作台** 与 **可一键下载到本地安装的 Chrome Manifest V3 扩展 `.zip`**。
- 需要在扩展中内置大体积离线数据（词典、词书、PDF.js、KaTeX 字体）并保证冷启动毫秒级响应与双端行为一致。

---

## 核心架构规范

### 1. Single Source of Truth（彻底消除双栈逻辑漂移）
- **绝对不要**把同一套业务算法（7 语种识别、词形还原 Lemma、FSRS 复习调度、流式 SSE 解析、站点规则、历史栈、离线导出、Markdown 保护）分别手写一份在 `src/` 和 `chrome-extension/`。
- 将所有纯 TypeScript 共享模块沉淀在 `src/shared/*`，通过单一入口 `src/shared/coreBundleEntry.ts` 暴露，在构建脚本中用 `esbuild` 编译成零依赖 IIFE：
  - `format: 'iife'`、`target: ['es2022', 'chrome116']`、`charset: 'utf8'` → 输出 `chrome-extension/lumina-core.js`。
- 同步第三方静态资源（`katex` + 20 份 woff2、`pdfjs-dist/legacy/build` + 168 份 cmaps + 16 份 standard fonts）也由同一构建脚本完成，确保 `npm run pack` 与在线 `/api/extension/download` 产物完全一致。
- **单一版本号事实源与自动递增**：以 `src/shared/version.ts`（`LUMINA_VERSION`）为唯一真相，通过 `npm run version:bump` 一键同步 `package.json`、`chrome-extension/manifest.json`、扩展 HTML 角标、`chrome-extension/README.md` 与 `reusable-skills/README.md`。

### 2. 零损坏标准 ZIP 下载协议（彻底根治 macOS / Windows 解压报错）
- **严禁使用 `JSZip.generateAsync({ platform: 'UNIX' })`** 生成供用户下载的 `.zip`：
  - JSZip 对 DEFLATE（method 8）误写 `versionNeeded = 10`（PKWARE APPNOTE 4.4.3.2 要求 `>= 20`），且混合 Unix 外部属性容易被 macOS Archive Utility（Error 1/22/79）或 Windows 资源管理器拒收。
- **必须使用纯 PKWARE APPNOTE 6.3.x 构造器（见本包 `templates/standardZip.ts`）**：
  - `versionMadeBy = 0x0014`（2.0 MS-DOS/FAT）
  - `versionNeeded = 20`（DEFLATE）/ `10`（STORE）
  - `generalPurposeBitFlag = 0x0800`（UTF-8 文件名，无 bit-3 data descriptor）
  - 已压缩文件（`.gz` / `.png` / `.jpg` / `.webp` / `.woff2`）采用 `STORE`，避免二次压缩浪费 CPU；静态条目启动时预压缩缓存在内存（单次组装 `< 1ms`）。
- **服务端传输加固**：
  - Express 压缩中间件必须显式跳过二进制下载路径，强制响应头：`Content-Type: application/zip`、`Content-Encoding: identity`、`X-Content-Type-Options: nosniff`、`X-*-Zip-Size`、`X-*-Zip-Crc32`。
  - 同步提供 `?encoding=base64` 纯文本 JSON 兜底路由，防止反向代理或 iframe 环境改写二进制流。
- **客户端落盘前自检**：
  - 校验前 4 字节魔数 `PK\x03\x04`、末尾 EOCD `PK\x05\x06`、总字节长度与 IEEE CRC-32；任一失败则自动请求 `?encoding=base64` 解码重验后再触发 `<a download>`。

### 3. MV3 Service Worker 冷启动与离线大数据规范
- MV3 Service Worker 闲置约 30 秒即休眠销毁内存。**禁止**每次唤醒重新 `fetch` + `JSON.parse` 十余 MB 的单一 JSON 文件。
- **标准解法**：
  1. 构建期将大词库切分为按首字母组织的 **Gzip 分片**（如 27 个 `.json.gz` 分片，38,626 词压缩后 ~3.9MB），结合规则词形还原压缩残差映射，浏览器用原生 `DecompressionStream('gzip')` 按需解压。
  2. 写入 **IndexedDB** 持久化，并在 `manifest.json` 声明 `"unlimitedStorage"` 权限；服务端 Web 预览侧则可将同一份分片水合至 **Node SQLite（WAL 模式）**，并在优雅退出时执行 `PRAGMA wal_checkpoint(TRUNCATE)` 与幂等 `close()`。
  3. 高频写状态避免整块覆盖 `chrome.storage.local` 引发全标签页 `onChanged` 广播风暴。

### 4. MV3 交互一致性与隐蔽雷区清单
- **Shadow DOM 浮窗交互纪律**：
  - 标题栏拖拽（`makeDraggable`）必须排除 `button, a, select, option, input, textarea`，防止操作下拉框误触发拖拽；隐藏/关闭卡片时必须立即执行 `activeDragCleanup()` 清理全局监听。
  - 点击切换翻译引擎时**不要自动重排按钮顺序**，保持固定位置与 `1–7` 快捷键稳定。
- **Popup 快捷翻译体验**：
  - 源语言为 `auto` 时点击互换语言，必须保持 `sourceLang = 'auto'` 只翻转 `targetLang`，且仅在译文非空时回填输入框。
  - Popup 降级调用系统 `speechSynthesis` 时必须保留 `ja-JP` / `ko-KR` / `fr-FR` / `de-DE` / `es-ES` 等全部 7 语种，不得硬编码回落成 `en-US`。
- **语法与声明陷阱**：
  - 禁止用 `const` 声明后续会重新赋值的缓存容器。修改任意 `chrome-extension/*.js` 后必须执行 `node --check`。
- **自定义受限请求头 & 后台音频**：
  - 修改 `Origin` / `User-Agent` / `Cookie` 必须用 `declarativeNetRequest`（静态 `rule_resources` + 运行时 `updateSessionRules` 双保险）。
  - 后台音频通过 `chrome.offscreen` 播放，并用 Promise 锁防并发 `createDocument` 竞态。
- **ZIP 内容校验陷阱**：不要直接对压缩后的 `.zip` Buffer 做明文 `.includes(version)`，应检验条目清单、响应头与 `unzip -t` / `python3 zipfile.testzip()`。

---

## 发布前强制门禁（Release Gate）
1. 运行 `npm run version:bump` 同步全仓版本号。
2. `node --check` 扫过所有改动过的 `chrome-extension/*.js`。
3. `npm run pack` 与在线 `/api/extension/download` 均通过完整性校验且条目一致。
4. `npm test` + `tsc --noEmit` + `npm run build` 全部通过。
