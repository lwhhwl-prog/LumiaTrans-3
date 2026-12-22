---
name: high-perf-interactive-ui
description: Enforce 120fps interaction hygiene, stable spatial toolbar ordering (anti-MRU scrambling), race-free async lookup state management, and full feature-closure regression guards in complex React and Vanilla JS web apps.
---

# 高频交互性能、稳定空间排序与异步状态防串场 Skill（v3.1.9）

## 适用场景
- 含有大列表（50+ 句段/词条）、划词浮窗、多引擎切换栏、实时查词与收藏夹/词本管理闭环的交互密集型前端应用。

---

## 1. 120fps 高频交互与首屏减重铁律
- **长列表 Hover 零重渲染**：严禁将 `hoveredItemId` 存入父组件 React `useState`（鼠标扫过会触发整表重渲染）。统一改用外层容器事件委托 + `classList.toggle('is-hovered')` 控制高亮，并用 `React.memo` 隔离行组件。
- **杜绝 `pointermove` 布局抖动（Layout Thrashing）**：严禁在每帧 `pointermove` 内调用 `getBoundingClientRect()`。在 `pointerenter` / `resize` 时缓存尺寸，并在单次 coalesced `requestAnimationFrame` 中只更新 CSS 变量或 `transform: translate3d(...)`。
- **窗口化渐进渲染与懒加载**：大文档/长词表默认渲染首屏窗口（如 80 段）并通过底部 `IntersectionObserver` 哨兵按需扩展；大型依赖（`pdfjs-dist`、`jszip`、`katex`）和重型工作台区块全部按需 `React.lazy` / 动态 `import()`，非首屏区块加 `content-visibility: auto`。
- **滑动指示条（Elastic Pill）可靠测量**：当按钮内容宽度变化（如溢出菜单项激活显示在「更多」槽位）或容器缩放时，在 `requestAnimationFrame` 中重测 `offsetLeft`/`offsetWidth` 并更新指示条位置。

---

## 2. 稳定空间排序原则（警惕 MRU 自动重排陷阱）
- **真实用户测试教训（v3.1.5 修正）**：
  - 早期版本曾把每次点击的翻译引擎自动置顶到第 1 槽（MRU 排序），结果实测发现极其反直觉：**每次切引擎按钮都在跳位置，用户刚记住的 1–7 数字快捷键和肌肉记忆瞬间作废**。
- **正确规范**：
  - 工具栏与浮窗引擎按钮**始终保持固定顺序**，点击切换只移动高亮激活态；
  - 若存在溢出菜单（如 3 个常驻槽 + 「更多」下拉），选中溢出项时仅在「更多」按钮上回显当前引擎名称并高亮，**不重排数组顺序**，确保 `1–7` 快捷键与视觉顺序永远一致。
  - Tooltip 与菜单提示数字必须与实际引擎总数严格同步（如 7 个引擎写 `1–7`，切勿残留旧的 `1–6`）。

---

## 3. 异步查询防串场与防竞态铁律
- **现象复盘**：连续查词（如先查英文词再查中文词，或快速切换翻译引擎）时，若采用局部 state 合并，极易把上一次查词留下的双语例句、音标或词根字段残留到新结果卡片中；慢请求晚返回还会覆盖快请求结果。
- **强制规范**：
  1. 维护递增请求序号 `const seq = ++requestSeqRef.current`，所有异步 `await` 恢复后先判断 `if (seq !== requestSeqRef.current) return`，并配合 `AbortController` 取消过期请求。
  2. 每次发起新查询或切换引擎前，**同步完整清空**上一条结果的附加结构化字段（`dictEntry`、`etymology`、`examples`、`phonetics`），严禁靠局部 spread 残留旧字段。
  3. 双向查词补全：当源语言为中文且译文为单个英文词时，主动触发反向词典/词根查询，补齐双音标、词性、词根助记与双语例句。
  4. 支持查词前进/后退历史栈（`Alt + ← / →`）与 0ms 客户端 LRU 缓存命中。

---

## 4. 核心交互闭环与「重构防回退」铁律
- **收藏/词本闭环检查表**：
  1. 持久化统一的 `defaultFavoriteBookId`（Web 与扩展端数据结构对齐）。
  2. 新建自定义词本时提供「设为默认收藏」选项，所有收藏入口（浮窗星标、快捷键 `S`、阅读器解析卡、弹窗）统一校验**是否属于当前默认收藏目标**，绝不将「内置考试词书已有」误高亮为「用户已收藏」。
  3. 删除当前默认收藏词本时自动安全回退到内置默认词本并刷新所有页面状态。
- **重构护栏**：每修复一个交互闭环缺陷，必须立刻补写独立回归单元测试（如 `tests/defaultFavorite.test.ts`、`tests/lookupHistory.test.ts`、`tests/readerCompleteness.test.ts`），把业务规则锁进 `npm test`。

---

## 5. SPA 宿主页面 DOM 安全性（Chrome 扩展 Content Script）
- 浮窗 UI 始终挂载在独立 **Shadow DOM** 内，彻底隔离宿主页面样式与全局 CSS 污染。
- 在 React / Vue / Next.js 等 SPA 页面做生词标记或高亮时，谨慎使用 `replaceChild` 拆分文本节点，避免破坏框架 Virtual DOM；支持站点级规则（`siteRules`）按域名禁用划词或高亮，并结合词形还原（Lemma）提高命中率。
