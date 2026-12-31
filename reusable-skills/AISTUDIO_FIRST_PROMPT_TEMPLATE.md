# AI Studio 新项目首轮提示词模板（一键复制 · v3.2.1）

> 在 AI Studio 新建项目时，先写清楚你的产品需求，然后把下面这段 **《工程质量与体验避坑宪章》** 直接贴在消息末尾，可一次性跳过我们在多轮真实项目迭代、性能加速与用户实测中踩过的所有底层深坑与交互反人类陷阱。

---

```markdown
## 工程质量与跨端体验避坑宪章（请严格遵守）

### 1. 产品体验与交互习惯铁律
- **零门槛开箱即用**：免费能力默认可用、免配置 API Key；专业能力（自定义大模型/API Key）作为可选增强项，不得阻塞首屏主流程。
- **隐私本地优先**：用户上传或拖入的文档/数据优先纯前端本地离线解析，不上传第三方服务器。
- **模块状态解耦**：独立的子工作台（如文档精读 vs 划词翻译）必须维护各自的语言与引擎局部状态，严禁打开一份文档时污染全局划词配置；重开历史书架文档时完整恢复原语言与引擎并保留原始 `createdAt`。
- **空间记忆与快捷键稳定**：严禁在用户点击切换引擎或工具栏按钮时自动重排按钮位置（MRU 自动置顶会破坏肌肉记忆和 `1–7` 快捷键）；自由粘贴区必须同时支持划词、直接点击「翻译当前文本」和 `Ctrl/Cmd + Enter`。
- **语言互换不锁死自动识别**：当 `sourceLang === 'auto'` 时点击互换语言，必须保持 `sourceLang` 仍为 `'auto'`，只翻转 `targetLang`；固定原文语言的文档阅读器使用静态 `自动(英) → 中` 指示而非破坏性互换按钮。
- **诚实的状态表达与完整闭环**：已完成（100%）的任务渲染不可点击的绿色状态徽标（并在次级菜单提供「重新翻译全文」）；空状态直接展示最近历史/书架；打开文档后提供明确的一键关闭按钮并彻底中止在途请求。

### 2. 拖拽、键盘与焦点卫生（防误触与按键劫持）
- **可拖拽标题栏必须排除所有交互控件**：`pointerdown` 拖拽处理器必须忽略 `button, a, select, option, input, textarea, [role="menu"]`，且原生 `<select>` 容器需额外 `onPointerDown={(e) => e.stopPropagation()}`。
- **全局快捷键必须遵守前景弹窗与视口作用域**：所有前景弹窗/浮窗标记 `data-lumina-modal="1"`；嵌入页面的工作台快捷键（`/`, `F`, `J/K`, `Space`, `Esc` 等）在前景弹窗开启或工作台不在当前视口/焦点内时必须让行。点击浮卡外部自动收起；点击阅读区空白处清除当前选中句，恢复方向键与空格原生滚屏。
- **学习/测验输入焦点与防误退**：拼写/填空核对或翻卡后立刻对输入框调用 `.blur()`，且快捷键守卫必须放行 `disabled`/`readOnly` 输入框，确保 `1–4` / `Space` / `Enter` / `R` 立即可用；进行中的背词/测验会话按 `Esc` 需弹出内联确认条（再按一次确认退出），防止误触丢进度。
- **吸顶导航锚点偏移**：所有 `#section` 锚点区块（含 `Suspense` 占位）必须加 `scroll-mt-20`；顶部全局导航栏只放终端用户核心主按钮，工程/开发工具入口下沉到源码/开发区块。

### 3. 如果涉及 ZIP 打包下载 / Chrome MV3 扩展
- **禁止**使用 `JSZip` 生成供用户下载的 `.zip`（macOS 归档实用工具与 Windows 资源管理器易报解压错误）。使用严格遵循 PKWARE APPNOTE 6.3.x 的纯 ZIP 构造器（`versionMadeBy = 0x0014` MS-DOS、DEFLATE 用 `versionNeeded = 20`、STORE 用于 `.gz/.png/.woff2`、UTF-8 标志 `0x0800`、无 bit-3 数据描述符）。
- 服务端下载路由必须设置 `Content-Type: application/zip`、`Content-Encoding: identity`（跳过 Express 压缩中间件）、`X-Content-Type-Options: nosniff`、大小与 CRC-32 校验头，并提供 `?encoding=base64` 兜底；前端落盘前校验 `PK\x03\x04`、`PK\x05\x06`、字节数与 CRC-32，异常自动走 Base64 重试。
- Web 与 Chrome 扩展采用 **Shared Core 单一事实来源**：纯逻辑放 `src/shared/`，扩展侧经 `esbuild` 编译为零依赖 IIFE；离线大词库采用 Gzip 分片 + IndexedDB + `unlimitedStorage`，严禁 MV3 Service Worker 每次唤醒重复解析大 JSON。
- 所有版本号由单一源文件管理，每次实质修改自动递增补丁子版本（如 `npm run version:bump`）。

### 4. 如果涉及本地 PDF / DOCX / EPUB / 网页解析与大文档翻译
- `pdfjs-dist` v5/v6+ **必须**引入 `pdfjs-dist/legacy/build/pdf.mjs` 与 `pdfjs-dist/legacy/build/pdf.worker.min.mjs`（含 ES2026 垫片），调用 `getDocument` 前先 `buffer.slice(0)` 独立克隆防 Worker 转移导致 `detached ArrayBuffer`，销毁统一调用 `loadingTask.destroy()`，并离线托管 `cMapUrl` 与 `standardFontDataUrl`。
- `pdfjs-dist`、`jszip`、`katex` 等重型库一律动态 `import()` 按需加载。
- 大文档翻译使用 **视口优先队列（P0 可见段 → P1 预取 → P2 全文）+ 句级 LRU 记忆 + 批内去重 + 行内公式/代码占位保护**，显著降低延迟与 token 消耗。

### 5. 如果涉及多语种免费语音朗读（TTS）
- 同一引擎下全语种（中/英/美/日/韩/法/德/西）统一路由，严禁短词偷偷混用其他引擎。
- 客户端请求与浏览器 `SpeechSynthesis` 降级**必须完整保留非中英文语种码**（`ja-JP` / `ko-KR` / `fr-FR` / `de-DE` / `es-ES`），音色匹配按 `locale.split('-')[0]` 先精确匹配再匹配语种前缀，严禁把非中文全折成 `en-US`。
- 缓存键必须包含引擎与语言标识；设置页发音测试传 `bypassCache: true` 直测当前配置。

### 6. 后端安全、韧性与每次交付验收闭环
- 凡接收用户自定义 URL 的服务端接口（自定义 LLM 端点、网页正文抓取等），必须通过 SSRF 守卫校验（禁止 localhost、内网 IPv4/IPv6、云元数据地址及危险重定向），并配置超时、体积上限、断路器与并发请求去重（`inFlightMap`）。
- 长列表（50+ 项）禁止将 hover ID 放进父组件 React state；异步查词必须带递增 `requestSeq` 并在新请求发起前清空旧附加字段防数据串场。
- 每次交付必须通过：`node --check`（扩展 JS）、`npm test`、`tsc --noEmit`、`npm run build` 与打包完整性校验。
```
