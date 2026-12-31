/**
 * Single source of truth for Lumina Translate version across
 * Web Studio, Express API server, Shared Core bundle, Chrome Extension manifest, and docs.
 * Subsequent modifications auto-increment the patch sub-version via `npm run version:bump`.
 */
export const LUMINA_VERSION = '3.2.1';

/**
 * Increments the semantic patch/sub-version (e.g. `3.1.1` -> `3.1.2`).
 */
export function incrementPatchVersion(version: string): string {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version || '').trim());
  if (!match) {
    throw new Error(`Invalid semantic version "${version}". Expected MAJOR.MINOR.PATCH.`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]) + 1;
  return `${major}.${minor}.${patch}`;
}
