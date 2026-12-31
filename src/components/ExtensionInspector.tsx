import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Check, Download } from 'lucide-react';
import type { ExtensionFile } from '../types';
import { ElasticPillIndicator, SpotlightOverlay, useElasticPill, useSpotlightPointer } from './GlassMotionPrimitives';
import { FolderTabCard, type FolderTabItem } from './FolderTabCard';

type SourceGroupId = 'core' | 'background' | 'reader' | 'ui';

const SOURCE_GROUP_DEFS: ReadonlyArray<{
  id: SourceGroupId;
  label: string;
  files: ReadonlySet<string>;
}> = [
  {
    id: 'core',
    label: '核心与划词',
    files: new Set(['content.js', 'manifest.json', 'lumina-core.js', 'config-defaults.js', 'edge-tts-rules.json']),
  },
  {
    id: 'background',
    label: '后台与引擎',
    files: new Set([
      'background.js',
      'bg-translate.js',
      'bg-dict.js',
      'bg-tts.js',
      'bg-vocab.js',
      'bg-snapshot-ocr.js',
      'offscreen.html',
      'offscreen.js',
    ]),
  },
  {
    id: 'reader',
    label: '阅读与词本',
    files: new Set([
      'reader.html',
      'reader.js',
      'reader-rich-render.js',
      'reader-pdf-view.js',
      'reader-export.js',
      'reader-explain.js',
      'doc-parser.js',
      'vocab.html',
      'vocab.js',
      'offline-library.js',
    ]),
  },
  {
    id: 'ui',
    label: '弹窗与设置',
    files: new Set(['popup.html', 'popup.js', 'options.html', 'options.js', 'README.md', 'GEMINI_VIDEO_PROMPT.md']),
  },
];

function getGroupForFile(fileName: string): SourceGroupId {
  for (const g of SOURCE_GROUP_DEFS) {
    if (g.files.has(fileName)) return g.id;
  }
  return 'core';
}

interface ExtensionInspectorProps {
  onDownloadExtension: () => void;
  downloading: boolean;
  onDownloadSkillsKit?: () => void;
  downloadingSkills?: boolean;
}

export const ExtensionInspector: React.FC<ExtensionInspectorProps> = React.memo(({
  onDownloadExtension,
  downloading,
  onDownloadSkillsKit,
  downloadingSkills = false,
}) => {
  const [files, setFiles] = useState<ExtensionFile[]>([]);
  const [activeGroup, setActiveGroup] = useState<SourceGroupId>('core');
  const [selectedName, setSelectedName] = useState<string>('content.js');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  const hasFetchedRef = useRef(false);
  const tabTrackRef = useRef<HTMLDivElement | null>(null);
  const codeCardSpotlight = useSpotlightPointer<HTMLDivElement>({ tiltDeg: 0 });
  const tipCardSpotlight = useSpotlightPointer<HTMLDivElement>({ tiltDeg: 1.8 });

  const groupedFiles = useMemo(() => {
    const map: Record<SourceGroupId, ExtensionFile[]> = {
      core: [],
      background: [],
      reader: [],
      ui: [],
    };
    for (const f of files) {
      map[getGroupForFile(f.name)].push(f);
    }
    return map;
  }, [files]);

  const activeGroupFiles = groupedFiles[activeGroup];
  const tabPillRef = useElasticPill(tabTrackRef, selectedName, { deps: [activeGroup, activeGroupFiles.length] });

  const folderTabs = useMemo<Array<FolderTabItem<SourceGroupId>>>(
    () =>
      SOURCE_GROUP_DEFS.map((g) => ({
        id: g.id,
        label: g.label,
        meta:
          groupedFiles[g.id].length > 0 ? (
            <span
              className={`text-[11px] font-mono tabular-nums ${
                activeGroup === g.id
                  ? 'text-[#0071e3] dark:text-[#60aeff]'
                  : 'text-slate-400 dark:text-slate-500'
              }`}
            >
              {groupedFiles[g.id].length}
            </span>
          ) : undefined,
      })),
    [activeGroup, groupedFiles],
  );

  const handleSelectGroup = useCallback(
    (nextGroup: SourceGroupId) => {
      setActiveGroup(nextGroup);
      const list = groupedFiles[nextGroup];
      if (list.length > 0 && !list.some((f) => f.name === selectedName)) {
        setSelectedName(list[0].name);
      }
    },
    [groupedFiles, selectedName],
  );

  const activeControllerRef = useRef<AbortController | null>(null);

  const fetchFiles = useCallback((force = false) => {
    if (!force && hasFetchedRef.current) return;
    hasFetchedRef.current = true;
    activeControllerRef.current?.abort();
    const controller = new AbortController();
    activeControllerRef.current = controller;
    setLoading(true);
    setLoadError(null);
    fetch('/api/extension/files', { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data: { files?: ExtensionFile[] }) => {
        if (controller.signal.aborted) return;
        if (Array.isArray(data.files) && data.files.length > 0) {
          setFiles(data.files);
          if (!data.files.some((f) => f.name === 'content.js')) {
            setSelectedName(data.files[0].name);
          }
        } else {
          setLoadError('未读取到扩展源码文件');
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!controller.signal.aborted) {
          setLoadError('加载扩展源码失败，请稍后重试');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
  }, []);

  useEffect(() => {
    const el = sectionRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      fetchFiles(false);
    } else {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            observer.disconnect();
            fetchFiles(false);
          }
        },
        { rootMargin: '420px 0px' },
      );
      observer.observe(el);
      return () => {
        observer.disconnect();
        activeControllerRef.current?.abort();
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      };
    }

    return () => {
      activeControllerRef.current?.abort();
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, [fetchFiles]);

  const currentFile = useMemo(
    () => files.find((f) => f.name === selectedName) || files[0],
    [files, selectedName],
  );
  const deferredFile = useDeferredValue(currentFile);

  const handleCopy = useCallback(async () => {
    if (!currentFile) return;
    await navigator.clipboard.writeText(currentFile.content).catch(() => {});
    setCopied(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1400);
  }, [currentFile]);

  return (
    <>
      {/* Real Manifest V3 Source Browser */}
      <section ref={sectionRef} id="source" className="scroll-mt-20 cv-section py-20 border-t border-slate-900/[0.06] dark:border-white/[0.08]">
        <div className="mx-auto max-w-[1160px] px-6 lg:px-8">
          <div className="flex flex-wrap items-end justify-between gap-6 mb-10">
            <div className="max-w-2xl">
              <h2 className="font-display text-[28px] md:text-[32px] font-semibold tracking-[-0.025em] text-slate-950 dark:text-white">
                完整 Chrome Manifest V3 源码一览
              </h2>
              <p className="mt-2.5 text-[15px] leading-relaxed text-slate-600 dark:text-slate-400">
                采用 Shadow DOM 样式隔离、LRU 翻译与音频缓存、请求并发去重及 Offscreen 稳定音频通道，导出的压缩包解压即可直接在 Chrome 中加载运行。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {onDownloadSkillsKit && (
                <button
                  type="button"
                  onClick={onDownloadSkillsKit}
                  disabled={downloadingSkills}
                  title="下载跨项目复用 Skill 沉淀包（含 5 套工程 SKILL.md、提示词模板、全局避坑宪章与 3 份零依赖标准模块）"
                  className="liquid-btn-glass inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-xs font-medium text-slate-800 dark:text-slate-100 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{downloadingSkills ? '打包中…' : '沉淀 Skill .zip'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={onDownloadExtension}
                disabled={downloading}
                className="liquid-btn-primary inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{downloading ? '正在打包…' : '下载完整扩展 .zip'}</span>
              </button>
            </div>
          </div>

          <FolderTabCard
            tabs={folderTabs}
            activeId={activeGroup}
            onSelect={handleSelectGroup}
            ariaLabel="扩展源码模块分类"
            onPointerMove={codeCardSpotlight.onPointerMove}
            onPointerLeave={codeCardSpotlight.onPointerLeave}
            overflowHidden
            headerRight={
              currentFile ? (
                <div className="flex items-center gap-3 shrink-0">
                  <span className="text-[11.5px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {currentFile.name} · {(currentFile.size / 1024).toFixed(1)} KB
                  </span>
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="liquid-btn-glass inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-slate-700 hover:text-slate-950 dark:text-slate-200 dark:hover:text-white transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copied ? '已复制' : '复制代码'}</span>
                  </button>
                </div>
              ) : null
            }
          >
            {/* Lightweight Secondary File Bar inside the active chapter */}
            <div className="flex items-center justify-between gap-4 px-5 py-2.5 border-b border-slate-900/[0.07] dark:border-white/[0.08] overflow-x-auto">
              <div
                ref={tabTrackRef}
                className="gm-pill-track flex items-center gap-1"
                role="tablist"
                aria-label="当前模块源码文件"
              >
                <ElasticPillIndicator pillRef={tabPillRef} variant="accent" className="rounded-lg" />
                {activeGroupFiles.map((f) => (
                  <button
                    key={f.name}
                    type="button"
                    role="tab"
                    data-pill-key={f.name}
                    aria-selected={currentFile?.name === f.name}
                    onClick={() => setSelectedName(f.name)}
                    className={`relative z-10 px-3 py-1.5 rounded-lg font-mono text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      currentFile?.name === f.name
                        ? 'text-[#0071e3] dark:text-[#60aeff] font-medium'
                        : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                    }`}
                  >
                    {f.name}
                  </button>
                ))}
              </div>
            </div>

            {/* Code Viewport */}
            <div className="crystal-scroll max-h-[420px] overflow-auto p-5 bg-white/45 dark:bg-[#090d14]/55">
              {loading ? (
                <div className="space-y-2.5 py-4">
                  <div className="h-3.5 w-2/3 rounded-md crystal-shimmer" />
                  <div className="h-3.5 w-4/5 rounded-md crystal-shimmer" />
                  <div className="h-3.5 w-1/2 rounded-md crystal-shimmer" />
                </div>
              ) : loadError ? (
                <div className="py-8 flex flex-col items-center justify-center gap-3 text-center">
                  <p className="text-xs text-slate-500 dark:text-slate-400">{loadError}</p>
                  <button
                    type="button"
                    onClick={() => fetchFiles(true)}
                    className="liquid-btn-glass px-3.5 py-1.5 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap cursor-pointer"
                  >
                    重新加载源码
                  </button>
                </div>
              ) : (
                <pre className="font-mono text-[12.5px] leading-[1.7] text-slate-800 dark:text-slate-200 whitespace-pre">
                  <code>{deferredFile?.content}</code>
                </pre>
              )}
            </div>
          </FolderTabCard>
        </div>
      </section>

      {/* Clean 3-Step Chrome Installation Guide */}
      <section id="install" className="scroll-mt-20 cv-section py-20 border-t border-slate-900/[0.06] dark:border-white/[0.08]">
        <div className="mx-auto max-w-[1160px] px-6 lg:px-8">
          <div className="max-w-2xl mb-12">
            <h2 className="font-display text-[28px] md:text-[32px] font-semibold tracking-[-0.025em] text-slate-950 dark:text-white">
              三步装入 Chrome 浏览器
            </h2>
            <p className="mt-2.5 text-[15px] leading-relaxed text-slate-600 dark:text-slate-400">
              无需构建命令，内置已生成的扩展图标与完整配置页，解压即可运行。
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-10">
            <div className="space-y-2.5">
              <div className="font-display text-sm font-semibold text-[#0071e3] dark:text-[#60aeff] tabular-nums">
                01. 下载并解压扩展包
              </div>
              <p className="text-[14.5px] leading-[1.7] text-slate-600 dark:text-slate-400">
                点击顶部「下载插件 .zip」获取已同步你当前偏好的完整压缩包，解压到本地文件夹（根目录直接包含 <span className="font-mono text-xs text-slate-800 dark:text-slate-200">manifest.json</span>，无多层嵌套）。
              </p>
            </div>

            <div className="space-y-2.5">
              <div className="font-display text-sm font-semibold text-[#0071e3] dark:text-[#60aeff] tabular-nums">
                02. 加载已解压的扩展程序
              </div>
              <p className="text-[14.5px] leading-[1.7] text-slate-600 dark:text-slate-400">
                在 Chrome 地址栏输入 <span className="font-mono text-xs text-slate-800 dark:text-slate-200">chrome://extensions</span>，开启右上角「开发者模式」，点击「加载已解压的扩展程序」并选中解压后的文件夹。
              </p>
            </div>

            <div className="space-y-2.5">
              <div className="font-display text-sm font-semibold text-[#0071e3] dark:text-[#60aeff] tabular-nums">
                03. 配置模型与语音密钥
              </div>
              <p className="text-[14.5px] leading-[1.7] text-slate-600 dark:text-slate-400">
                打开插件设置页，填入 Gemini / DeepSeek / Qwen API Key 或有道翻译「应用 ID + 应用密钥」，并导入 Google Cloud Service Account <span className="font-mono text-xs text-slate-800 dark:text-slate-200">.json</span> 密钥文件，即可测试连通与双语朗读。
              </p>
            </div>
          </div>

          <div
            onPointerMove={tipCardSpotlight.onPointerMove}
            onPointerLeave={tipCardSpotlight.onPointerLeave}
            className="crystal-panel mt-10 rounded-2xl px-5 py-4 text-[13.5px] leading-[1.7] text-slate-600 dark:text-slate-300"
          >
            <SpotlightOverlay />
            <span className="font-semibold text-slate-900 dark:text-white">后续更新插件免重新配置 API：</span>
            请勿在 <span className="font-mono text-xs text-slate-800 dark:text-slate-200">chrome://extensions</span> 点击「移除」，只需将新版 ZIP 直接解压覆盖到原插件目录后点击扩展卡片上的「刷新（↻）」即可 100% 自动保留全部已有密钥；如需彻底重装或更换电脑，扩展设置页顶部内置「导出配置备份 / 导入配置恢复」，一键即可还原全部密钥。
          </div>
        </div>
      </section>
    </>
  );
});
