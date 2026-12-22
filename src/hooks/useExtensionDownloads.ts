import { useCallback, useEffect, useRef, useState } from 'react';
import type { ExtensionConfig } from '../types';
import { decodeBase64ToBytes, verifyZipBytes } from '../lib/zipVerify';
import { LUMINA_VERSION } from '../shared/version';
import type { SqlitePackageMeta } from '../lib/vocabPrefs';

export interface DownloadToastState {
  kind: 'ok' | 'error';
  message: string;
}

interface UseExtensionDownloadsOptions {
  config: ExtensionConfig;
  isDark: boolean;
}

export function useExtensionDownloads({ config, isDark }: UseExtensionDownloadsOptions) {
  const [downloading, setDownloading] = useState(false);
  const [downloadingSkills, setDownloadingSkills] = useState(false);
  const [downloadToast, setDownloadToast] = useState<DownloadToastState | null>(null);
  const downloadToastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (downloadToastTimerRef.current !== null) {
        window.clearTimeout(downloadToastTimerRef.current);
      }
    };
  }, []);

  const showDownloadToast = useCallback((kind: 'ok' | 'error', message: string) => {
    setDownloadToast({ kind, message });
    if (downloadToastTimerRef.current !== null) window.clearTimeout(downloadToastTimerRef.current);
    downloadToastTimerRef.current = window.setTimeout(() => {
      downloadToastTimerRef.current = null;
      setDownloadToast(null);
    }, 4500);
  }, []);

  const handleDownloadExtension = useCallback(async () => {
    setDownloading(true);
    const payload = JSON.stringify({
      provider: config.provider,
      geminiModel: config.geminiModel,
      deepseekModel: config.deepseekModel,
      deepseekThinking: config.deepseekThinking,
      qwenModel: config.qwenModel,
      qwenThinking: config.qwenThinking,
      youdaoDomain: config.youdaoDomain,
      customOpenAiModel: config.customOpenAiModel,
      customOpenAiEndpoint: config.customOpenAiEndpoint,
      customOpenAiTemperature: config.customOpenAiTemperature,
      customOpenAiThinking: config.customOpenAiThinking,
      streamingEnabled: config.streamingEnabled !== false,
      dictOverlayWriteback: config.dictOverlayWriteback === true,
      geminiEndpoint: config.geminiEndpoint,
      deepseekEndpoint: config.deepseekEndpoint,
      qwenEndpoint: config.qwenEndpoint,
      youdaoEndpoint: config.youdaoEndpoint,
      sourceLang: config.sourceLang || 'auto',
      targetLang: config.targetLang,
      style: config.style,
      triggerMode: config.triggerMode,
      theme: isDark ? 'dark' : config.theme,
      popoverFontSize: config.popoverFontSize,
      floatingBallEnabled: config.floatingBallEnabled !== false,
      siteRules: config.siteRules || [],
      ttsEngine: config.ttsEngine,
      edgeVoice: config.edgeVoice,
      geminiTtsModel: config.geminiTtsModel,
      geminiTtsEndpoint: config.geminiTtsEndpoint,
      ttsStylePrompt: config.ttsStylePrompt,
      voicePersona: config.voicePersona,
      englishAccent: config.englishAccent,
      speakingRate: config.speakingRate,
    });

    try {
      let verifiedBytes: Uint8Array<ArrayBuffer> | null = null;
      let extVersion = LUMINA_VERSION;
      let verifiedCrc32 = '';
      let bundledBooks = 0;
      let bundledWords = 0;

      // Primary path: direct binary download with client-side PK magic + EOCD + CRC-32 validation
      try {
        const res = await fetch('/api/extension/download', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        });
        if (res.ok) {
          extVersion = res.headers.get('X-Lumina-Version') || extVersion;
          bundledBooks = Number(res.headers.get('X-Lumina-Vocab-Books')) || 0;
          bundledWords = Number(res.headers.get('X-Lumina-Vocab-Words')) || 0;
          const expectedSize = Number(res.headers.get('X-Lumina-Zip-Size')) || null;
          const expectedCrc = res.headers.get('X-Lumina-Zip-Crc32');
          const bytes = new Uint8Array(await res.arrayBuffer());
          const check = verifyZipBytes(bytes, expectedSize, expectedCrc);
          if (check.ok) {
            verifiedBytes = bytes;
            verifiedCrc32 = check.crc32;
          }
        }
      } catch {
        // Fall through to proxy-immune Base64 JSON transport
      }

      // Automatic fallback: proxy-immune JSON Base64 transport if binary stream was altered
      if (!verifiedBytes) {
        const b64Res = await fetch('/api/extension/download?encoding=base64', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        });
        if (!b64Res.ok) {
          showDownloadToast('error', '扩展包打包失败，请稍后重试。');
          return;
        }
        const json = (await b64Res.json()) as {
          version?: string;
          byteLength?: number;
          crc32?: string;
          base64?: string;
          vocabStats?: { bookCount?: number; dictWordCount?: number };
        };
        if (!json.base64) {
          showDownloadToast('error', '未收到有效的扩展包数据，请重试。');
          return;
        }
        extVersion = json.version || extVersion;
        bundledBooks = json.vocabStats?.bookCount || bundledBooks;
        bundledWords = json.vocabStats?.dictWordCount || bundledWords;
        const decoded = decodeBase64ToBytes(json.base64);
        const check = verifyZipBytes(decoded, json.byteLength || null, json.crc32 || null);
        if (!check.ok) {
          showDownloadToast('error', `扩展包完整性校验未通过：${check.reason}`);
          return;
        }
        verifiedBytes = decoded;
        verifiedCrc32 = check.crc32;
      }

      const blob = new Blob([verifiedBytes], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Lumina-Translate-Extension-v${extVersion}.zip`;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 30_000);

      const sizeLabel =
        verifiedBytes.byteLength >= 1024 * 1024
          ? `${(verifiedBytes.byteLength / (1024 * 1024)).toFixed(2)} MB`
          : `${(verifiedBytes.byteLength / 1024).toFixed(0)} KB`;
      const vocabPart =
        bundledBooks > 0 && bundledWords > 0
          ? `含 ${bundledBooks} 本离线词书 · ${bundledWords.toLocaleString()} 词 ECDICT 词典 · `
          : '';
      showDownloadToast('ok', `已通过校验（${vocabPart}${sizeLabel} · ${verifiedCrc32.toUpperCase()}），解压即可加载`);
    } catch {
      showDownloadToast('error', '下载过程中网络中断，请点击重试。');
    } finally {
      setDownloading(false);
    }
  }, [config, isDark, showDownloadToast]);

  const handleDownloadSkillsKit = useCallback(async () => {
    setDownloadingSkills(true);
    try {
      let verifiedBytes: Uint8Array<ArrayBuffer> | null = null;
      let kitVersion = LUMINA_VERSION;
      let verifiedCrc32 = '';

      try {
        const res = await fetch('/api/skills/download', { method: 'GET' });
        if (res.ok) {
          kitVersion = res.headers.get('X-Lumina-Version') || kitVersion;
          const expectedSize = Number(res.headers.get('X-Lumina-Zip-Size')) || null;
          const expectedCrc = res.headers.get('X-Lumina-Zip-Crc32');
          const bytes = new Uint8Array(await res.arrayBuffer());
          const check = verifyZipBytes(bytes, expectedSize, expectedCrc);
          if (check.ok) {
            verifiedBytes = bytes;
            verifiedCrc32 = check.crc32;
          }
        }
      } catch {
        // Fall through to proxy-immune Base64 JSON transport
      }

      if (!verifiedBytes) {
        const b64Res = await fetch('/api/skills/download?encoding=base64', { method: 'GET' });
        if (!b64Res.ok) {
          showDownloadToast('error', 'Skill 沉淀包打包失败，请稍后重试。');
          return;
        }
        const json = (await b64Res.json()) as {
          version?: string;
          byteLength?: number;
          crc32?: string;
          base64?: string;
        };
        if (!json.base64) {
          showDownloadToast('error', '未收到有效的 Skill 沉淀包数据，请重试。');
          return;
        }
        kitVersion = json.version || kitVersion;
        const decoded = decodeBase64ToBytes(json.base64);
        const check = verifyZipBytes(decoded, json.byteLength || null, json.crc32 || null);
        if (!check.ok) {
          showDownloadToast('error', `Skill 沉淀包完整性校验未通过：${check.reason}`);
          return;
        }
        verifiedBytes = decoded;
        verifiedCrc32 = check.crc32;
      }

      const blob = new Blob([verifiedBytes], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Lumina-AIStudio-Skills-Kit-v${kitVersion}.zip`;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 30_000);

      const sizeLabel = `${(verifiedBytes.byteLength / 1024).toFixed(1)} KB`;
      showDownloadToast('ok', `Skill 沉淀包已下载（4 套工程 Skill + 首轮模板 · ${sizeLabel} · ${verifiedCrc32.toUpperCase()}）`);
    } catch {
      showDownloadToast('error', 'Skill 沉淀包下载中断，请点击重试。');
    } finally {
      setDownloadingSkills(false);
    }
  }, [showDownloadToast]);

  const downloadSqliteFile = useCallback(
    async (sqliteMeta: SqlitePackageMeta | null) => {
      try {
        const sizeBytes = sqliteMeta?.fileSizeBytes || 0;
        const sizeLabel =
          sizeBytes >= 1024 * 1024
            ? `${(sizeBytes / 1024 / 1024).toFixed(1)} MB`
            : sizeBytes > 0
              ? `${(sizeBytes / 1024).toFixed(1)} KB`
              : '离线包';

        // Stream large SQLite databases directly via native browser download to avoid buffering 170MB+ in JS RAM
        const a = document.createElement('a');
        a.href = '/api/vocab/sqlite/download';
        a.download = 'lumina-ecdict-offline.sqlite';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => a.remove(), 4_000);

        showDownloadToast(
          'ok',
          `正在流式下载自包含 SQLite 3 离线词库（约 ${sizeLabel} · 含 ${(sqliteMeta?.totalBaseWords || 0).toLocaleString()} 基础词条与全部词书）`,
        );
      } catch {
        showDownloadToast('error', '下载 SQLite 离线包时发生异常，请重试。');
      }
    },
    [showDownloadToast],
  );

  return {
    downloading,
    downloadingSkills,
    downloadToast,
    showDownloadToast,
    handleDownloadExtension,
    handleDownloadSkillsKit,
    downloadSqliteFile,
  };
}
