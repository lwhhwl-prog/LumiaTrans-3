/**
 * Lumina Translate — Master Resumable Orchestrator for the 15-Hour Dictionary Iteration (M1..M6)
 *
 * Usage:
 *   npx tsx scripts/dict-v5/run-pipeline.ts --milestone=all
 *   npx tsx scripts/dict-v5/run-pipeline.ts --milestone=m2
 *   npx tsx scripts/dict-v5/run-pipeline.ts --milestone=m4 --seed-only
 *   npx tsx scripts/dict-v5/run-pipeline.ts --milestone=m6 --det-only
 *
 * Safely persists JSONL checkpoints after every batch and fast-fails cleanly if the Free Tier
 * daily RPD quota is exhausted, so re-running the exact same command resumes with zero wasted work.
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { LEDGER_PATH, ROOT_DIR } from './common';

const VALID = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'all'] as const;
type Target = (typeof VALID)[number];

const SCRIPT_MAP: Record<Exclude<Target, 'all'>, string> = {
  m1: 'scripts/dict-v5/m1-clean-and-ipa.ts',
  m2: 'scripts/dict-v5/m2-core-deep-polish.ts',
  m3: 'scripts/dict-v5/m3-longtail-enrich.ts',
  m4: 'scripts/dict-v5/m4-roots-and-nuances.ts',
  m5: 'scripts/dict-v5/m5-wordbooks-v5.ts',
  m6: 'scripts/dict-v5/m6-qa-and-pack.ts',
};

function main() {
  const args = process.argv.slice(2);
  let target: Target = 'all';
  const extraFlags: string[] = [];

  for (const a of args) {
    if (a.startsWith('--milestone=')) {
      const v = a.slice(12) as Target;
      if (VALID.includes(v)) target = v;
    } else {
      extraFlags.push(a);
    }
  }

  const order: Array<Exclude<Target, 'all'>> =
    target === 'all' ? ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'] : [target];

  for (const step of order) {
    const ledger = fs.existsSync(LEDGER_PATH)
      ? (JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf-8')) as Record<string, { status?: string }>)
      : {};
    if (target === 'all' && ledger[step]?.status === 'done' && !extraFlags.includes('--force')) {
      console.log(`[orchestrator] Skipping already-completed ${step} (pass --force to re-run)`);
      continue;
    }
    const cmd = `npx tsx ${SCRIPT_MAP[step]} ${extraFlags.join(' ')}`.trim();
    console.log(`\n[orchestrator] === Running ${step.toUpperCase()} (${cmd}) ===`);
    execSync(cmd, { cwd: ROOT_DIR, stdio: 'inherit' });

    const updated = fs.existsSync(LEDGER_PATH)
      ? (JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf-8')) as Record<string, { status?: string }>)
      : {};
    if (updated[step]?.status === 'paused_quota') {
      console.warn(
        `[orchestrator] ${step.toUpperCase()} paused cleanly due to Gemini API daily quota exhaustion. Re-run this command after quota reset or attaching a billing-enabled API key.`,
      );
      break;
    }
  }
}

main();
