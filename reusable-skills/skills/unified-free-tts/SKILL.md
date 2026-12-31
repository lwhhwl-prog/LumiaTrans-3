---
name: unified-free-tts
description: Design a zero-key, consistent-voice 7-language multilingual TTS pipeline (zh/en-US/en-GB/ja/ko/fr/de/es) across Web and Chrome MV3 extensions using Microsoft Edge Neural TTS, proper multilingual SpeechSynthesis fallback, LRU/IndexedDB audio caching, and playback rate control.
---

# 7 语种统一音色免费神经语音（TTS）Skill（v3.2.1）

## 适用场景
- 语言学习、划词翻译、双语阅读器、听写/磨耳朵等需要「免注册免 Key、支持中/英/美/日/韩/法/德/西 7 语种自然发音、跨端一致」的应用。

---

## 核心设计原则

### 1. 单一引擎一致性（严禁跨引擎混音）
- 用户选定某个 TTS 引擎（如「微软 Edge 神经语音」、「Gemini-TTS」或「Google Cloud Chirp 3: HD」）后，**所有语种与中英混排**必须全部由该引擎统一朗读。
- **反面坑**：切忌为追求短词秒开而偷偷把单个英文词分流到其他词典语音，导致同一页面听出完全不同的割裂音色。
- **正确做法**：集中维护 7 语种检测与音色映射（`detectTextLanguage` + `resolveVoiceForEngine`），先确定语种/口音，再路由到当前选定引擎下的对应音色。

### 2. 全链路 7 语种透传（彻底修复日/韩/法/德/西被误读成英文）
- **历史真实 Bug 复盘**：客户端曾写过 `const requestLang = isExplicitAccent ? resolvedAccent : lang.startsWith('zh') ? 'zh-CN' : ''`，且浏览器 `SpeechSynthesis` 降级写过 `const prefix = lowerLocale.startsWith('zh') ? 'zh' : 'en'`，导致日文（`ja-JP`）、韩文（`ko-KR`）、法文（`fr-FR`）、德文（`de-DE`）、西文（`es-ES`）全部丢掉语种提示并用英语语音朗读！
- **铁律**：
  1. 客户端向 `/api/tts` 发请求时，只要传入的 `lang` 非空且非 `'auto'`，**必须原样透传**（`zh-CN` / `en-US` / `en-GB` / `ja-JP` / `ko-KR` / `fr-FR` / `de-DE` / `es-ES`），并纳入前端与服务端缓存键。
  2. 浏览器 `SpeechSynthesis` 降级（Web 与 Chrome 扩展 Popup 同步遵循）：
     - 语种前缀统一取 `const prefix = lowerLocale.split('-')[0] || 'en'`；
     - 优先匹配「精确 locale + 优质音色」→「精确 locale」→「语种前缀 + 优质音色」→「语种前缀」，优质音色正则覆盖多语种主流神经声线（如 `kyoko|otoya|nanami|yuna|sunhi|thomas|denise|anna|katja|elena|monica`）；
     - 遇到非中英文语种时，直接按该 `requestLang` 朗读整段，**不得**经中英混排切分器强行改写为 `en-US`。

### 3. 微软 Edge Neural TTS 双通道容灾（解决 Chrome 扩展 403）
- 微软原生 WebSocket 接口对 `Origin`、`User-Agent`、`Cookie (muid)` 与 `Sec-MS-GEC`（5 分钟时间桶）校验极严。
- **推荐分层通道**：
  - **通道 1（首选）**：Bing Translator HTTPS Neural TTS（`/tfettts`），支持 `www.bing.com` 与 `cn.bing.com` 双域名容灾；若新版 Multilingual 音色异常，自动回退经典神经音色。
  - **通道 2（备选）**：Edge Direct WebSocket + `Sec-MS-GEC v2` + 从响应头 `Date` 自动校准本地时钟偏差 `clockSkewSeconds`。
  - **Chrome MV3 请求头注入**：静态 `declarative_net_request` + 运行时 `updateSessionRules` 双保险覆盖微软语音域名。
  - **最终兜底**：全通道不可用时降级浏览器系统多语种语音，并提示原因，不静默永久篡改用户引擎设置。

### 4. 三级音频缓存、并发去重与防重叠播放
- **服务端**：`inFlightTts` 并发去重（同一音频并发请求共享一次上游合成）+ 有界 LRU 缓存 + 断路器记录延迟与失败率。
- **客户端**：内存真 LRU 缓存 + IndexedDB 离线音频缓存（供「磨耳朵/离线听写」零延迟复播）；缓存键必须包含 `engine | voice | lang | accent | rate | text`。
- **设置页真测**：试听按钮必须传 `bypassCache: true` 直测当前配置，并回显实际命中引擎与音色。
- **防重叠控制**：维护递增令牌 `ttsSeqRef` 与 `AbortController`，新朗读触发时立即中止旧请求、`pause()` 并 `revokeObjectURL` 释放旧音频，全链路透传 `speakingRate` 倍速。
