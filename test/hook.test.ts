import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { changedDocs, hookTarget } from '../src/hook.js';
import { makeTmpRepo } from './helpers/tmp.js';

describe('hookTarget', () => {
  it('checks the doc an edit tool wrote', () => {
    const payload = { hook_event_name: 'PostToolUse', tool_input: { file_path: '/r/docs/a.md' } };
    expect(hookTarget(JSON.stringify(payload))).toEqual({ kind: 'files', files: ['/r/docs/a.md'] });
  });

  it('reads the files of a Codex apply_patch', () => {
    const patch = [
      '*** Begin Patch',
      '*** Update File: docs/guide.md',
      '@@',
      '-old',
      '+new',
      '*** Add File: src/new.ts',
      '+export {};',
      '*** Update File: README.md',
      '*** Move to: docs/readme.md',
      '*** Delete File: docs/gone.md',
      '*** End Patch',
    ].join('\n');
    const payload = {
      hook_event_name: 'PostToolUse',
      tool_name: 'apply_patch',
      tool_input: { command: patch },
    };
    expect(hookTarget(JSON.stringify(payload))).toEqual({
      kind: 'files',
      files: ['docs/guide.md', 'README.md', 'docs/readme.md'],
    });
    expect(hookTarget('{"tool_input":{"command":"ls docs/a.md"}}')).toEqual({ kind: 'none' });
  });

  it('ignores edits of other files and a stop hook that already blocked', () => {
    expect(hookTarget('{"tool_input":{"file_path":"src/a.ts"}}')).toEqual({ kind: 'none' });
    expect(hookTarget('{"hook_event_name":"Stop","stop_hook_active":true}')).toEqual({
      kind: 'none',
    });
  });

  it('checks the changed docs on a stop event', () => {
    expect(hookTarget('{"hook_event_name":"Stop","stop_hook_active":false}')).toEqual({
      kind: 'changed',
    });
  });

  it('rejects input that is not a JSON object', () => {
    expect(() => hookTarget('nope')).toThrow('--hook expects the hook payload as JSON on stdin');
    expect(() => hookTarget('[]')).toThrow('--hook expects a JSON object on stdin');
  });
});

describe('changedDocs', () => {
  it('lists modified and untracked docs against HEAD', async () => {
    const repo = makeTmpRepo({ 'README.md': '# a\n', 'src/a.ts': '' }, { git: true });
    try {
      repo.git('add', '-A');
      repo.git('commit', '-qm', 'init');
      repo.git('mv', 'src/a.ts', 'src/b.ts');

      writeFileSync(`${repo.dir}/README.md`, '# b\n');
      writeFileSync(`${repo.dir}/NEW.md`, '# new\n');
      const docs = (await changedDocs(repo.dir)).map((f) => f.slice(repo.dir.length + 1)).sort();
      expect(docs).toEqual(['NEW.md', 'README.md']);
    } finally {
      repo.cleanup();
    }
  });

  it('is empty outside a git repository', async () => {
    const repo = makeTmpRepo({ 'README.md': '' });
    try {
      expect(await changedDocs(repo.dir)).toEqual([]);
    } finally {
      repo.cleanup();
    }
  });
});
