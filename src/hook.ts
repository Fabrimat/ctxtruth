import { resolve } from 'node:path';
import { changedFiles, git } from './git/diff.js';

/** What a coding agent's hook payload asks ctxtruth to check. */
export type HookTarget =
  | { kind: 'files'; files: string[] }
  /** A stop or turn-end event: the docs changed in the working tree. */
  | { kind: 'changed' }
  /** Nothing to check (a non-doc edit, or a stop hook that already blocked once). */
  | { kind: 'none' };

const DOC = /\.(?:md|mdc|mdx)$/i;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Reads a Claude Code or Codex hook payload (JSON on stdin). `PostToolUse` of an edit tool names
 * the file in `tool_input.file_path` (Claude Code) or in the `apply_patch` text of
 * `tool_input.command` (Codex); `Stop` names none and sets `stop_hook_active` once a stop hook has
 * already blocked, which must not loop.
 */
export function hookTarget(text: string): HookTarget {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error('--hook expects the hook payload as JSON on stdin');
  }
  if (!isRecord(payload)) throw new Error('--hook expects a JSON object on stdin');
  if (payload.stop_hook_active === true) return { kind: 'none' };
  const input = payload.tool_input;
  if (isRecord(input)) {
    const file = input.file_path ?? input.path;
    // Codex edits through `apply_patch`, whose input is the patch text.
    const files =
      typeof file === 'string'
        ? [file]
        : typeof input.command === 'string'
          ? patchedFiles(input.command)
          : [];
    const docs = files.filter((f) => DOC.test(f));
    return docs.length > 0 ? { kind: 'files', files: docs } : { kind: 'none' };
  }
  return { kind: 'changed' };
}

/** Files an `apply_patch` patch adds, updates or moves to (deleted files are not checked). */
function patchedFiles(patch: string): string[] {
  if (!patch.includes('*** Begin Patch')) return [];
  return [...patch.matchAll(/^\*\*\* (?:Add File|Update File|Move to): (.+?)\s*$/gm)].map(
    (m) => m[1] as string,
  );
}

/** Docs changed in the working tree of `root` (against HEAD, untracked included), as paths. */
export async function changedDocs(root: string): Promise<string[]> {
  let head: string;
  try {
    head = (await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).trim();
  } catch {
    return []; // not a git repository, or no commit yet
  }
  const { changed } = await changedFiles(root, head);
  return [...changed].filter((f) => DOC.test(f)).map((f) => resolve(root, f));
}
