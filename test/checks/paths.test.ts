import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathsCheck } from '../../src/checks/paths.js';
import type { Claim } from '../../src/types.js';
import { makeClaim, makeCtx, makeIndex } from '../helpers/repo.js';
import { makeTmpRepo } from '../helpers/tmp.js';

const claim = (value: string, over: Partial<Claim> = {}) =>
  makeClaim({ kind: 'path', value, ...over });
const finding = (c: Claim, message: string, suggestion?: string) => ({
  file: c.file,
  line: c.line,
  col: c.col,
  checkId: 'paths',
  severity: 'error',
  message,
  ...(suggestion ? { suggestion } : {}),
});

const files = [
  'README.md',
  'src/index.ts',
  'src/util/helpers.ts',
  'docs/guide.md',
  'docs/src/only.ts',
];
const ctx = makeCtx(makeIndex({ files }));

describe('paths check', () => {
  it('passes an existing file relative to the root', async () => {
    const c = claim('src/index.ts');
    expect(await pathsCheck.run([c], ctx)).toEqual([
      { claim: c, checkId: 'paths', status: 'pass', resolvedFiles: ['src/index.ts'] },
    ]);
  });

  it('prefers the doc-relative resolution', async () => {
    const c = claim('src/only.ts', { file: 'docs/guide.md' });
    expect((await pathsCheck.run([c], ctx))[0]?.resolvedFiles).toEqual(['docs/src/only.ts']);
  });

  it('falls back to the repo root', async () => {
    const c = claim('src/index.ts', { file: 'docs/guide.md' });
    expect((await pathsCheck.run([c], ctx))[0]?.resolvedFiles).toEqual(['src/index.ts']);
  });

  it('anchor=root skips doc-relative resolution', async () => {
    const c = claim('src/only.ts', { file: 'docs/guide.md', meta: { anchor: 'root' } });
    const [r] = await pathsCheck.run([c], ctx);
    expect(r?.status).toBe('fail');
    expect(r?.resolvedFiles).toEqual(['src/only.ts']);
  });

  it('passes directories, and dir=true requires one', async () => {
    const d = claim('src/util/');
    expect((await pathsCheck.run([d], ctx))[0]?.status).toBe('pass');
    const f = claim('src/index.ts', { meta: { dir: 'true' } });
    expect((await pathsCheck.run([f], ctx))[0]?.status).toBe('fail');
  });

  it('escaping the repo is unknown', async () => {
    const c = claim('../../etc/passwd', { file: 'docs/guide.md' });
    expect(await pathsCheck.run([c], ctx)).toEqual([
      {
        claim: c,
        checkId: 'paths',
        status: 'unknown',
        reason: 'outside repository',
        resolvedFiles: [],
      },
    ]);
  });

  it('suggests the single moved file by basename', async () => {
    const c = claim('src/lib/helpers.ts');
    expect(await pathsCheck.run([c], ctx)).toEqual([
      {
        claim: c,
        checkId: 'paths',
        status: 'fail',
        finding: finding(
          c,
          'Path `src/lib/helpers.ts` does not exist (moved to `src/util/helpers.ts`?)',
          'src/util/helpers.ts',
        ),
        resolvedFiles: ['src/lib/helpers.ts'],
      },
    ]);
  });

  it('suggests the closest path of the same extension', async () => {
    const c = claim('src/indx.ts');
    expect(await pathsCheck.run([c], ctx)).toEqual([
      {
        claim: c,
        checkId: 'paths',
        status: 'fail',
        finding: finding(
          c,
          'Path `src/indx.ts` does not exist (did you mean `src/index.ts`?)',
          'src/index.ts',
        ),
        resolvedFiles: ['src/indx.ts'],
      },
    ]);
  });

  it('does not suggest an ambiguous basename or a distant path, and uses ctx severity', async () => {
    const amb = makeCtx(makeIndex({ files: ['a/x.ts', 'b/x.ts'] }), 'warning');
    const c = claim('a/zzzzzzzzzz/x.ts');
    const [r] = await pathsCheck.run([c], amb);
    expect(r?.finding).toEqual({
      ...finding(c, 'Path `a/zzzzzzzzzz/x.ts` does not exist'),
      severity: 'warning',
    });
  });
});

describe('paths check: gitignored', () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    while (cleanups.length) cleanups.pop()?.();
  });

  it('reports ignored missing paths as unknown, others as fail', async () => {
    const repo = makeTmpRepo(
      { '.gitignore': 'dist/\n.env\ncoverage/\n', 'a.txt': '' },
      { git: true },
    );
    cleanups.push(repo.cleanup);
    const c = makeCtx(makeIndex({ files: ['.gitignore', 'a.txt', 'src/a.ts'], root: repo.dir }));
    const ignoredClaims = [
      claim('dist/'),
      claim('dist/main.js'),
      claim('.env'),
      claim('coverage/lcov.info'),
    ];
    const missing = claim('src/nope.txt');
    const results = await pathsCheck.run([...ignoredClaims, missing], c);
    expect(results.map((r) => [r.status, r.reason])).toEqual([
      ['unknown', 'gitignored'],
      ['unknown', 'gitignored'],
      ['unknown', 'gitignored'],
      ['unknown', 'gitignored'],
      ['fail', undefined],
    ]);
  });

  it('returns unknown for weak claims whose first segment is not a directory', async () => {
    const c = claim('react-dom/client', { meta: { shape: 'weak' } });
    expect(await pathsCheck.run([c], ctx)).toEqual([
      {
        claim: c,
        checkId: 'paths',
        status: 'unknown',
        reason: 'not a repository path',
        resolvedFiles: [],
      },
    ]);
  });

  it('verifies weak claims anchored in an existing directory', async () => {
    const ok = claim('src/util', { meta: { shape: 'weak' } });
    const bad = claim('src/gone', { meta: { shape: 'weak' } });
    const [r1, r2] = await pathsCheck.run([ok, bad], ctx);
    expect(r1?.status).toBe('pass');
    expect(r2?.finding?.message).toBe('Path `src/gone` does not exist');
  });

  it('passes a bare filename that exists anywhere in the repo', async () => {
    const c = claim('helpers.ts');
    expect(await pathsCheck.run([c], ctx)).toEqual([
      { claim: c, checkId: 'paths', status: 'pass', resolvedFiles: ['src/util/helpers.ts'] },
    ]);
  });

  it('suggests a sibling whose name extends the missing stem', async () => {
    const c = claim('src/util/help.ts');
    const [r] = await pathsCheck.run([c], ctx);
    expect(r?.finding).toEqual(
      finding(
        c,
        'Path `src/util/help.ts` does not exist (did you mean `src/util/helpers.ts`?)',
        'src/util/helpers.ts',
      ),
    );
  });
});

describe('paths check: site links and generated files', () => {
  const site = makeCtx(
    makeIndex({
      files: [
        'README.md',
        'docs/.vitepress/config.ts',
        'docs/guide/index.md',
        'docs/guide/reporters.md',
        'docs/config/pool.md',
        'site/api.md',
      ],
      sites: [{ dir: 'docs', kind: 'VitePress' }],
    }),
  );
  const link = (value: string, file: string, meta?: Record<string, string>) =>
    claim(value, { file, source: 'link', ...(meta && { meta }) });
  const run = async (c: Claim) => (await pathsCheck.run([c], site))[0];

  it('resolves an extensionless link to `<p>.md` or the directory of `<p>/index.md`', async () => {
    expect(await run(link('../guide/reporters', 'docs/config/pool.md'))).toMatchObject({
      status: 'pass',
      resolvedFiles: ['docs/guide/reporters.md'],
    });
    expect((await run(link('guide', 'docs/x.md')))?.resolvedFiles).toEqual(['docs/guide']);
  });

  it('resolves a leading `/` from the site root, else from the top-level docs dir', async () => {
    const rooted = link('config/pool', 'docs/guide/x.md', { anchor: 'root' });
    expect((await run(rooted))?.resolvedFiles).toEqual(['docs/config/pool.md']);
    const plain = makeCtx(makeIndex({ files: ['docs/config/pool.md'] }));
    const [r] = await pathsCheck.run([rooted], plain);
    expect(r?.resolvedFiles).toEqual(['docs/config/pool.md']);
  });

  it('fails an unresolved extensionless link outside any docs site', async () => {
    expect(await run(link('site/gone', 'README.md'))).toMatchObject({ status: 'fail' });
  });

  it('is unknown for an unresolved site route under docs', async () => {
    for (const c of [
      link('config/gone', 'docs/guide/x.md', { anchor: 'root' }),
      link('logo.svg', 'docs/guide/x.md', { anchor: 'root' }),
      link('../guide/gone', 'docs/config/pool.md'),
    ]) {
      expect(await run(c), c.value).toMatchObject({ status: 'unknown', reason: 'site route' });
    }
  });

  it('still fails a missing file link with an extension, or extensionless inline code', async () => {
    expect((await run(link('docs/gone.md', 'README.md')))?.status).toBe('fail');
    expect((await run(link('docs/logo.svg', 'README.md', { anchor: 'root' })))?.status).toBe(
      'fail',
    );
    expect((await run(claim('docs/guide/gone/')))?.status).toBe('fail');
  });

  it('is unknown for a missing path the docs describe as a past location', async () => {
    const c = claim('ops/Dockerfile', { meta: { past: 'true' } });
    expect(await run(c)).toMatchObject({
      status: 'unknown',
      reason: 'described as a past location',
    });
  });

  it('is unknown for a missing path the docs describe as generated', async () => {
    const c = claim('docs/.vitepress/names.json', { meta: { generated: 'true' } });
    expect(await run(c)).toMatchObject({ status: 'unknown', reason: 'described as generated' });
    const there = claim('docs/.vitepress/config.ts', { meta: { generated: 'true' } });
    expect((await run(there))?.status).toBe('pass');
  });
});

describe('paths check: bare names and anchoring', () => {
  const index = makeIndex({
    files: ['.oxlintrc.jsonc', 'src/index.ts', 'packages/a/src/exports/client/index.ts'],
  });
  const run = async (c: Claim) => (await pathsCheck.run([c], makeCtx(index)))[0];

  it('is unknown for a missing bare name, a naming convention or a per-package dir', async () => {
    for (const c of [
      claim('my_module.ts'),
      claim('./kebab-case.test.ts'),
      claim('test', { meta: { dir: 'true' } }),
      claim('runner', { meta: { dir: 'true' } }),
    ]) {
      expect(await run(c), c.value).toMatchObject({ status: 'unknown', reason: 'bare name' });
    }
  });

  it('fails a bare name that is a typo-sized rename of one file next to it', async () => {
    expect((await run(claim('.oxlintrc.json')))?.finding).toMatchObject({
      message: 'Path `.oxlintrc.json` does not exist (did you mean `.oxlintrc.jsonc`?)',
      suggestion: '.oxlintrc.jsonc',
    });
    // Not a suffix (a file-name convention), not a file deep in another package.
    const deep = makeIndex({ files: ['server.tsx', 'packages/a/src/indexes.ts'] });
    for (const v of ['.server.tsx', 'indexes.js']) {
      expect((await pathsCheck.run([claim(v)], makeCtx(deep)))[0]?.status, v).toBe('unknown');
    }
  });

  it('is unknown for a path whose first dir is neither next to the doc nor at the root', async () => {
    for (const v of ['app/layout.tsx', 'exports/client/index.js', './styles/global.css']) {
      expect(await run(claim(v)), v).toMatchObject({
        status: 'unknown',
        reason: 'not anchored in the repository',
      });
    }
    expect((await run(claim('src/old/config.ts')))?.status).toBe('fail');
    expect((await run(claim('../src/gone.ts', { file: 'docs/a.md' })))?.status).toBe('fail');
  });
});

describe('paths check: optional, placeholder and import paths', () => {
  const index = makeIndex({
    files: ['src/index.ts', 'test/helpers/e2e.ts', 'packages/ui/src/fields/Text/index.tsx'],
  });
  const run = async (c: Claim) => (await pathsCheck.run([c], makeCtx(index)))[0];

  it('is unknown for a missing path the docs hedge as optional', async () => {
    const c = claim('src/flags.md', { meta: { hedged: 'true' } });
    expect(await run(c)).toMatchObject({ status: 'unknown', reason: 'described as optional' });
  });

  it('is unknown for a placeholder name', async () => {
    for (const value of ['packages/ui/src/fields/ComponentName', 'src/plugin-name.local.md']) {
      expect(await run(claim(value)), value).toMatchObject({
        status: 'unknown',
        reason: 'placeholder name',
      });
    }
  });

  it('passes a `.js` import specifier whose `.ts` source exists, only on an import line', async () => {
    expect(await run(claim('test/helpers/e2e.js', { meta: { import: 'true' } }))).toMatchObject({
      status: 'pass',
      resolvedFiles: ['test/helpers/e2e.ts'],
    });
    expect((await run(claim('test/helpers/e2e.js')))?.status).toBe('fail');
  });
});

describe('paths check: skills', () => {
  const skill = '.claude/skills/release/SKILL.md';
  const index = makeIndex({
    files: [
      'src/index.ts',
      'docs/guide.md',
      '.github/workflows/ci.yml',
      'apps/docs/scripts/search/run.ts',
      '.claude/skills/release/SKILL.md',
      '.claude/skills/release/references/notes.md',
    ],
  });
  const run = async (c: Claim) => (await pathsCheck.run([c], makeCtx(index)))[0];
  const inSkill = (value: string, over: Partial<Claim> = {}) =>
    claim(value, { file: skill, ...over });

  it('is unknown for a path that may belong to the project the skill describes', async () => {
    for (const c of [
      inSkill('src/server.ts'),
      inSkill('docs/deploy.md'),
      inSkill('.claude/settings.json'),
      inSkill('Users/me/app/main.ts', { meta: { anchor: 'root' } }),
      inSkill('docs/ci/chore/build', { meta: { shape: 'weak' } }),
      inSkill('scripts/search', { meta: { dir: 'true' } }),
      inSkill('references/schema.md'),
      claim('docs/deploy.md', { file: '.agents/skills/deploy/SKILL.md' }),
      claim('docs/deploy.md', { file: '.codex/skills/deploy/SKILL.md' }),
    ]) {
      expect(await run(c), `${c.file}: ${c.value}`).toMatchObject({
        status: 'unknown',
        reason: 'a skill may describe another project',
      });
    }
  });

  it('fails a path under a specific dir of the repo, or a link to a dir of the skill', async () => {
    for (const c of [
      inSkill('.github/workflows/release.yml'),
      inSkill('./.github/workflows/release.yml'),
      inSkill('references/checklist.md', { source: 'link' }),
    ]) {
      expect((await run(c))?.status, c.value).toBe('fail');
    }
  });

  it('still passes what exists, from the skill or the root', async () => {
    expect((await run(inSkill('references/notes.md')))?.status).toBe('pass');
    expect((await run(inSkill('src/index.ts')))?.status).toBe('pass');
  });

  it('keeps the usual rules for the same paths outside a skill', async () => {
    expect((await run(claim('docs/deploy.md')))?.status).toBe('fail');
  });
});

describe('paths check: pages, module specifiers, links through symlinks, other dirs', () => {
  const index = makeIndex({
    files: [
      'docs/api/conventions/root.tsx.md',
      'apps/studio/lib/telemetry/track.ts',
      'apps/studio/hooks/misc/index.tsx',
      'packages/scheduler/src/__tests__/purity.test.ts',
      'docs/docs/architecture/index.md',
      'packages/nodes/README.md',
    ],
  });
  const run = async (c: Claim) => (await pathsCheck.run([c], makeCtx(index)))[0];

  it('passes a link to a page named after a file', async () => {
    const c = claim('../api/conventions/root.tsx', {
      file: 'docs/guides/special-files.md',
      source: 'link',
    });
    expect(await run(c)).toMatchObject({
      status: 'pass',
      resolvedFiles: ['docs/api/conventions/root.tsx.md'],
    });
    // Inline code is not a link: the file itself must exist.
    expect((await run(claim('docs/api/conventions/root.tsx')))?.status).toBe('fail');
  });

  it('passes an extensionless module specifier, to a file or an index', async () => {
    const at = { file: 'apps/studio/AGENTS.md', meta: { shape: 'weak' } };
    expect(await run(claim('lib/telemetry/track', at))).toMatchObject({
      status: 'pass',
      resolvedFiles: ['apps/studio/lib/telemetry/track.ts'],
    });
    expect((await run(claim('hooks/misc', at)))?.status).toBe('pass');
  });

  it('is unknown for a path that exists below another dir', async () => {
    for (const c of [
      claim('src/__tests__/purity.test.ts', { file: 'packages/engine/AGENTS.md' }),
      claim('../architecture/index.md', { file: 'docs/AGENTS.md' }),
    ]) {
      expect(await run(c), c.value).toMatchObject({
        status: 'unknown',
        reason: 'may be relative to another dir',
      });
    }
  });

  it('is unknown for a placeholder, an example or a path of another repository', async () => {
    expect(await run(claim('packages/nodes/YourService/'))).toMatchObject({
      reason: 'placeholder name',
    });
    expect(await run(claim('packages/nodes/x.ts', { meta: { example: 'true' } }))).toMatchObject({
      reason: 'an example',
    });
    expect(await run(claim('packages/nodes/y.ts', { meta: { external: 'true' } }))).toMatchObject({
      reason: 'in another repository',
    });
  });

  it.skipIf(process.platform === 'win32')(
    'passes a path through a tracked symlink that stays inside the repo, not an untracked file',
    async () => {
      const repo = makeTmpRepo(
        { 'skills/opt/SKILL.md': '# Opt\n', 'stray/x.md': '' },
        { git: true },
      );
      onTestFinished(repo.cleanup);
      const outside = makeTmpRepo({ 'secret.md': '' });
      onTestFinished(outside.cleanup);
      mkdirSync(join(repo.dir, '.agents'));
      symlinkSync('../skills', join(repo.dir, '.agents', 'skills'));
      symlinkSync(outside.dir, join(repo.dir, 'escape'));
      repo.git('add', '-A');
      // `escape/x` makes `escape` an indexed dir, so only the realpath check stops a pass.
      const files = ['.agents/skills', 'escape/x', 'skills/opt/SKILL.md', 'stray/x.md'];
      const ctx = makeCtx(makeIndex({ files, root: repo.dir }));
      const verdicts = await pathsCheck.run(
        [claim('.agents/skills/opt/SKILL.md'), claim('escape/secret.md'), claim('stray/y/x.md')],
        ctx,
      );
      // The escaping symlink never passes; an untracked file on disk does not count.
      expect(verdicts.map((r) => r.status)).toEqual(['pass', 'fail', 'fail']);
    },
  );

  it('passes a submodule and is unknown inside it', async () => {
    const repo = makeTmpRepo({ 'README.md': '' }, { git: true });
    onTestFinished(repo.cleanup);
    repo.git('update-index', '--add', '--cacheinfo', `160000,${'a'.repeat(40)},vendor/lib`);
    const ctx = makeCtx(makeIndex({ files: ['README.md', 'vendor/lib'], root: repo.dir }));
    const [sub, inner] = await pathsCheck.run(
      [claim('vendor/lib/', { meta: { dir: 'true' } }), claim('vendor/lib/src/a.ts')],
      ctx,
    );
    expect(sub?.status).toBe('pass');
    expect(inner).toMatchObject({ status: 'unknown', reason: 'inside a submodule' });
  });

  it('keeps Markdown links out of the inline-code readings', async () => {
    const link = { source: 'link' as const };
    expect((await run(claim('docs/architecture/index.md', link)))?.status).toBe('fail');
    expect(
      (await run(claim('docs/logo.png', { meta: { external: 'true' }, ...link })))?.status,
    ).toBe('fail');
  });

  it('is unknown for a placeholder in any segment', async () => {
    expect(await run(claim('packages/nodes/YourService/index.ts'))).toMatchObject({
      reason: 'placeholder name',
    });
  });
});
