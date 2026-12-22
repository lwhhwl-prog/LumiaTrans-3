/**
 * Lumina Translate — Automatic Sub-Version (Patch) Bumper & Single-Source Sync
 *
 * Usage:
 *   npm run version:bump             # Increments patch sub-version (e.g. 3.1.1 -> 3.1.2)
 *   npm run version:bump -- --set 3.1.1  # Sets an explicit version and syncs all files
 */

import fs from 'node:fs';
import path from 'node:path';
import { incrementPatchVersion } from '../src/shared/version';

export function syncAllVersionFiles(version: string, cwd = process.cwd()): string[] {
  const changed: string[] = [];

  // 1. package.json
  const pkgPath = path.resolve(cwd, 'package.json');
  if (fs.existsSync(pkgPath)) {
    const raw = fs.readFileSync(pkgPath, 'utf-8');
    const updated = raw.replace(/("version"\s*:\s*")[^"]+(")/, `$1${version}$2`);
    if (updated !== raw) {
      fs.writeFileSync(pkgPath, updated, 'utf-8');
      changed.push('package.json');
    }
  }

  // 2. chrome-extension/manifest.json
  const manifestPath = path.resolve(cwd, 'chrome-extension/manifest.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>;
    if (manifest.version !== version) {
      manifest.version = version;
      fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');
      changed.push('chrome-extension/manifest.json');
    }
  }

  // 3. chrome-extension/README.md
  const readmePath = path.resolve(cwd, 'chrome-extension/README.md');
  if (fs.existsSync(readmePath)) {
    const raw = fs.readFileSync(readmePath, 'utf-8');
    const updated = raw.replace(
      /^# Lumina Translate Chrome Extension \(v[0-9.]+\)/m,
      `# Lumina Translate Chrome Extension (v${version})`,
    );
    if (updated !== raw) {
      fs.writeFileSync(readmePath, updated, 'utf-8');
      changed.push('chrome-extension/README.md');
    }
  }

  // 4. chrome-extension/popup.html
  const popupPath = path.resolve(cwd, 'chrome-extension/popup.html');
  if (fs.existsSync(popupPath)) {
    const raw = fs.readFileSync(popupPath, 'utf-8');
    const updated = raw.replace(
      /(<span class="brand-ver">)v[0-9.]+(<\/span>)/,
      `$1v${version}$2`,
    );
    if (updated !== raw) {
      fs.writeFileSync(popupPath, updated, 'utf-8');
      changed.push('chrome-extension/popup.html');
    }
  }

  // 5. chrome-extension/options.html
  const optionsPath = path.resolve(cwd, 'chrome-extension/options.html');
  if (fs.existsSync(optionsPath)) {
    const raw = fs.readFileSync(optionsPath, 'utf-8');
    const updated = raw.replace(
      /(<h1>Lumina 设置 <span[^>]*>)v[0-9.]+(<\/span><\/h1>)/,
      `$1v${version}$2`,
    );
    if (updated !== raw) {
      fs.writeFileSync(optionsPath, updated, 'utf-8');
      changed.push('chrome-extension/options.html');
    }
  }

  // 6. chrome-extension/reader.html
  const readerPath = path.resolve(cwd, 'chrome-extension/reader.html');
  if (fs.existsSync(readerPath)) {
    const raw = fs.readFileSync(readerPath, 'utf-8');
    const updated = raw.replace(
      /(<span class="ver">)v[0-9.]+(<\/span>)/,
      `$1v${version}$2`,
    );
    if (updated !== raw) {
      fs.writeFileSync(readerPath, updated, 'utf-8');
      changed.push('chrome-extension/reader.html');
    }
  }

  // 7. reusable-skills docs & SKILL.md headers
  const skillDocPaths = [
    'reusable-skills/README.md',
    'reusable-skills/AISTUDIO_FIRST_PROMPT_TEMPLATE.md',
    'reusable-skills/skills/chrome-mv3-dual-runtime/SKILL.md',
    'reusable-skills/skills/local-doc-pdf-pipeline/SKILL.md',
    'reusable-skills/skills/unified-free-tts/SKILL.md',
    'reusable-skills/skills/high-perf-interactive-ui/SKILL.md',
    'reusable-skills/skills/ux-and-security-audit/SKILL.md',
  ];
  for (const relPath of skillDocPaths) {
    const absPath = path.resolve(cwd, relPath);
    if (!fs.existsSync(absPath)) continue;
    const raw = fs.readFileSync(absPath, 'utf-8');
    const updated = raw
      .replace(/^(# [^\n]*（(?:一键复制 · )?)v[0-9.]+(）)$/m, `$1v${version}$2`)
      .replace(/(演进到 `v)[0-9.]+(`)/g, `$1${version}$2`)
      .replace(/(v1\.7\.14 → v)[0-9.]+/g, `$1${version}`);
    if (updated !== raw) {
      fs.writeFileSync(absPath, updated, 'utf-8');
      changed.push(relPath);
    }
  }

  return changed;
}

function runCli() {
  const versionFilePath = path.resolve(process.cwd(), 'src/shared/version.ts');
  const rawVersionTs = fs.readFileSync(versionFilePath, 'utf-8');
  const currentMatch = /export const LUMINA_VERSION = '([0-9]+\.[0-9]+\.[0-9]+)';/.exec(rawVersionTs);
  if (!currentMatch) {
    throw new Error('Could not locate LUMINA_VERSION in src/shared/version.ts');
  }
  const currentVersion = currentMatch[1];

  const args = process.argv.slice(2);
  const setIdx = args.indexOf('--set');
  let nextVersion: string;
  if (setIdx !== -1 && args[setIdx + 1]) {
    const candidate = args[setIdx + 1].trim();
    if (!/^\d+\.\d+\.\d+$/.test(candidate)) {
      throw new Error(`Invalid --set version "${candidate}". Expected MAJOR.MINOR.PATCH.`);
    }
    nextVersion = candidate;
  } else {
    nextVersion = incrementPatchVersion(currentVersion);
  }

  if (nextVersion !== currentVersion) {
    const updatedTs = rawVersionTs.replace(
      /export const LUMINA_VERSION = '[0-9]+\.[0-9]+\.[0-9]+';/,
      `export const LUMINA_VERSION = '${nextVersion}';`,
    );
    fs.writeFileSync(versionFilePath, updatedTs, 'utf-8');
  }

  const synced = syncAllVersionFiles(nextVersion);
  console.log(
    `[version:bump] ${currentVersion} -> ${nextVersion}${synced.length ? ` (synced: ${synced.join(', ')})` : ' (all files already synced)'}`,
  );
}

const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirectEntry) {
  runCli();
}
