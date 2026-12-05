import { posix } from 'node:path';
import { SKILL_TARGETS } from '../config/schema.js';
import { matchesAny } from '../index/glob.js';
import type { CheckId, CheckResult, Claim, Severity } from '../types.js';

export function pass(claim: Claim, checkId: CheckId, resolvedFiles: string[]): CheckResult {
  return { claim, checkId, status: 'pass', resolvedFiles };
}

export function unknown(
  claim: Claim,
  checkId: CheckId,
  reason: string,
  resolvedFiles: string[] = [],
): CheckResult {
  return { claim, checkId, status: 'unknown', reason, resolvedFiles };
}

export function fail(
  claim: Claim,
  checkId: CheckId,
  severity: Severity,
  message: string,
  resolvedFiles: string[],
  suggestion?: string,
): CheckResult {
  return {
    claim,
    checkId,
    status: 'fail',
    finding: {
      file: claim.file,
      line: claim.line,
      col: claim.col,
      checkId,
      severity,
      message,
      ...(suggestion === undefined ? {} : { suggestion }),
    },
    resolvedFiles,
  };
}

/** Repo-relative POSIX dir of a doc file ('' for the root). */
export function docDir(file: string): string {
  const d = posix.dirname(file);
  return d === '.' ? '' : d;
}

export function packageJsonPath(dir: string): string {
  return dir ? `${dir}/package.json` : 'package.json';
}

/** An agent skill (`.claude/skills/<name>/SKILL.md`): it often describes other projects. */
export function isSkill(file: string): boolean {
  return matchesAny(file, SKILL_TARGETS);
}

export const OTHER_PROJECT = 'a skill may describe another project';

/**
 * A failure in a skill as `unknown`: names, versions and commands of another project (a library
 * the skill teaches, the app it scaffolds) look like drift against this one.
 */
export function inSkill(r: CheckResult): CheckResult {
  if (r.status !== 'fail' || !isSkill(r.claim.file)) return r;
  return unknown(r.claim, r.checkId, OTHER_PROJECT, r.resolvedFiles);
}
