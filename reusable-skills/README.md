# Lumina AI Studio 工程沉淀与复用 Skill 工具包（v3.1.9）

本工具包完整沉淀了 **Lumina Translate** 从 `v1.7.14` 演进到 `v3.1.9` 期间，在 **AI Studio** 中构建「Web 工作台 + Chrome MV3 扩展 + 本地 PDF/DOCX/EPUB/网页精读 + 7 语种免费神经语音 + SQLite/分片离线词库 + 专业背词工作台」双端应用所提炼出的 **5 套专项工程 Skill、1 份首轮提示词宪章、1 份全局避坑记录与 3 份可直接复用的零依赖标准模块**。

---

## 目录清单

```text
Lumina-AIStudio-Skills-Kit/
├── README.md                                            # 本使用说明与版本演进索引（自动同步版本号）
├── AISTUDIO_FIRST_PROMPT_TEMPLATE.md                    # AI Studio 新项目首轮提示词模板（一键复制）
├── ENGINEERING_LESSONS.md                               # 全局工程铁律与回归红线（Lesson 01–06）
├── skills/
│   ├── chrome-mv3-dual-runtime/SKILL.md                 # Web + Chrome MV3 双端同源、分片离线库与零损坏 ZIP 打包规范
│   ├── local-doc-pdf-pipeline/SKILL.md                  # 纯本地 PDF/DOCX/EPUB/网页/OCR 管线、视口优先加速与无损导出规范
│   ├── unified-free-tts/SKILL.md                        # 7 语种统一音色免费神经语音（Edge/系统降级/离线磨耳朵）规范
│   ├── high-perf-interactive-ui/SKILL.md                # 120fps 高频交互、稳定空间排序、异步防串场与模块解耦规范
│   └── ux-and-security-audit/SKILL.md                   # 真实用户习惯审计、键盘/焦点治理与服务端 SSRF/稳定性加固规范
└── templates/
    ├── standardZip.ts                                   # 零依赖纯 PKWARE APPNOTE 6.3.x ZIP 构造器
    ├── endpointGuard.ts                                 # 服务端 SSRF 与外链安全校验守卫
    └── circuitBreaker.ts                                    # 服务端断路器、并发去重与限流韧性原语
```

---

## 30 秒在其他 AI Studio 项目中复用

1. **新开一个 AI Studio 项目时**：
   - 打开 `AISTUDIO_FIRST_PROMPT_TEMPLATE.md`，复制整段模板贴到你的首轮 Prompt 末尾。
2. **做到特定专项功能时（按需投喂）**：
   - 要做 **Chrome 插件 + 一键下载 `.zip` + 离线大词库** → 粘贴 `skills/chrome-mv3-dual-runtime/SKILL.md` + 附上 `templates/standardZip.ts`。
   - 要做 **PDF / Word / EPUB / 网页 / OCR 本地解析与对照阅读器** → 粘贴 `skills/local-doc-pdf-pipeline/SKILL.md`。
   - 要做 **多语种免 Key 语音朗读 / 听写 / 磨耳朵** → 粘贴 `skills/unified-free-tts/SKILL.md`。
   - 要做 **大列表划词浮窗 / 多引擎切换 / 收藏夹闭环** → 粘贴 `skills/high-perf-interactive-ui/SKILL.md`。
   - 要做 **上线前用户习惯审计 / 键盘焦点排雷 / 接口安全加固** → 粘贴 `skills/ux-and-security-audit/SKILL.md` + 附上 `templates/endpointGuard.ts`、`templates/circuitBreaker.ts`。
3. **长期演进防回退**：
   - 把 `ENGINEERING_LESSONS.md` 放进新项目根目录，并在每次大重构前要求模型先阅读它并跑完回归测试与版本自增。

---

## 版本演进对照（v1.7.14 → v3.1.9 完整踩坑闭环）

| 阶段痛点 | 典型故障 | 本包对应 Skill / 模板 |
| :--- | :--- | :--- |
| ZIP 在 macOS/Windows 解压报错（Error 1/22/79） | JSZip 元数据不合规 + 反代篡改二进制 | `chrome-mv3-dual-runtime` + `templates/standardZip.ts` |
| Web 与扩展逻辑漂移、冷启动解析大 JSON 卡死 | 双栈重复实现 + SW 30s 休眠反复解析 | `chrome-mv3-dual-runtime` |
| Chrome 扩展调 Edge TTS 报 403、日韩法德西降级读成英文 | 浏览器禁改头 + 前端硬编码仅识别 `zh`/`en` | `unified-free-tts` |
| 导入 PDF 报 `detached ArrayBuffer` 或在 Chrome ≤ 144 崩溃 | Worker 转移分离缓冲 + PDF.js v6 缺垫片/缺 CMap | `local-doc-pdf-pipeline` |
| 大文档翻译慢、重复句重复调 API、关闭文档未中止请求 | 无视口优先队列、无句级记忆/批内去重、缺 Abort 清理 | `local-doc-pdf-pipeline` |
| 拖动浮窗劫持 `<select>`、切引擎 MRU 打乱 `1–7` 快捷键 | 拖拽黑名单漏掉表单控件 + 点击自动重排毁掉肌肉记忆 | `high-perf-interactive-ui` + `ux-and-security-audit` |
| 阅读器语言/引擎污染划词区、互换语言把 `auto` 锁死成中文 | 多工作台共用全局 state + `auto` 互换逻辑缺陷 | `ux-and-security-audit` |
| 阅读器全局快捷键误抢弹窗按键、背词核对后 `1–4` 失灵、单按 Esc 丢进度 | 无前景弹窗协议、输入未失焦、无退出二次确认 | `ux-and-security-audit` |
| 自定义模型地址 / 网页抓取接口存在 SSRF 风险、单机并发雪崩 | 未拦截内网/元数据 IP、未做请求去重与断路器 | `ux-and-security-audit` + `templates/endpointGuard.ts` + `templates/circuitBreaker.ts` |
| 多处版本号不同步、重构静默丢功能 | 手工改版本号漏改 + 缺少端到端闭环单测 | `ENGINEERING_LESSONS.md`（Lesson 03）+ 24 组回归测试 |
