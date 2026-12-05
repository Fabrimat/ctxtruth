import { afterEach, describe, expect, it } from 'vitest';
import { scriptsCheck } from '../../src/checks/scripts.js';
import { justRecipes, makeTargets, stripJsonc } from '../../src/checks/tools.js';
import type { CheckResult, Claim } from '../../src/types.js';
import { makeClaim, makeCtx, makeIndex } from '../helpers/repo.js';
import { makeTmpRepo } from '../helpers/tmp.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

/** Runs the scripts check on `claims` over a tmp repo made of `files`. */
async function run(files: Record<string, string>, claims: Claim[]): Promise<CheckResult[]> {
  const repo = makeTmpRepo(files);
  cleanups.push(repo.cleanup);
  const index = makeIndex({ files: Object.keys(files), root: repo.dir });
  return scriptsCheck.run(claims, makeCtx(index));
}

const task = (pm: string, value: string, meta: Record<string, string> = {}, file = 'README.md') =>
  makeClaim({ kind: 'script', value, file, meta: { pm, ...meta } });

const verdicts = (rs: CheckResult[]) =>
  rs.map((r) => [r.claim.value, r.status, r.finding?.message ?? r.reason]);

describe('make', () => {
  const MAKEFILE = [
    '.PHONY: build test lint',
    'VERSION := 1.0',
    'build: deps',
    '\tgo build ./...',
    'test lint:',
    '\tgo test ./...',
    'bin/app: main.go',
    '\tgo build -o $@',
    'release::',
    '\t@echo release',
    'phony-only-later:',
    '',
  ].join('\n');

  it('passes defined targets and fails missing ones with a suggestion', async () => {
    const rs = await run({ Makefile: MAKEFILE }, [
      task('make', 'build'),
      task('make', 'lint'),
      task('make', 'bin/app'),
      task('make', 'release'),
      task('make', 'tset'),
      task('make', 'VERSION'),
    ]);
    expect(verdicts(rs)).toEqual([
      ['build', 'pass', undefined],
      ['lint', 'pass', undefined],
      ['bin/app', 'pass', undefined],
      ['release', 'pass', undefined],
      ['tset', 'fail', 'Target `tset` is not defined in `Makefile` (did you mean `test`?)'],
      ['VERSION', 'fail', 'Target `VERSION` is not defined in `Makefile`'],
    ]);
    expect(rs[4]?.finding?.suggestion).toBe('test');
  });

  it('is unknown when includes, pattern rules or files could provide the target', async () => {
    const inc = await run({ Makefile: 'include common.mk\nbuild:\n' }, [task('make', 'test')]);
    expect(inc[0]?.reason).toBe('`Makefile` includes other makefiles');
    const pat = await run({ Makefile: '%.o: %.c\n\tcc $<\nbuild:\n' }, [task('make', 'x.o')]);
    expect(pat[0]?.status).toBe('unknown');
    const generated =
      'define RULE\nbuild-$(1):\nendef\n$(foreach s,api,$(eval $(call RULE,$(s))))\n';
    const ev = await run({ Makefile: generated }, [task('make', 'build-api')]);
    expect(ev[0]?.reason).toBe('`Makefile` generates rules with make functions');
    const implicit = await run({ Makefile: 'build:\n', 'hello.c': '' }, [task('make', 'hello')]);
    expect(implicit[0]?.reason).toBe('names a file make may build by an implicit rule');
    const object = await run({ Makefile: 'build:\n', 'src/foo.c': '' }, [
      task('make', 'src/foo.o'),
    ]);
    expect(object[0]?.status).toBe('unknown');
  });

  it('is unknown without a Makefile and when another Makefile defines the target', async () => {
    expect((await run({}, [task('make', 'build')]))[0]?.reason).toBe('no Makefile');
    const rs = await run({ Makefile: 'build:\n', 'app/Makefile': 'serve:\n' }, [
      task('make', 'serve'),
    ]);
    expect(rs[0]?.reason).toBe('defined in `app/Makefile`; may be run from there');
  });

  it('follows -C and a doc in a subdir', async () => {
    const files = { Makefile: 'build:\n', 'app/Makefile': 'serve:\n' };
    const rs = await run(files, [
      task('make', 'serve', { dir: 'app' }),
      task('make', 'serve', {}, 'app/README.md'),
      task('make', 'build', {}, 'docs/guide.md'),
    ]);
    expect(rs.map((r) => r.status)).toEqual(['pass', 'pass', 'pass']);
  });

  it('parses continuations, defines and comments', () => {
    const text = 'a \\\n b: c # comment\ndefine X\nnot: real\nendef\n# gone:\n.SUFFIXES:\n';
    expect([...makeTargets(text, 'Makefile').names]).toEqual(['a', 'b']);
  });
});

describe('just', () => {
  const JUSTFILE = [
    'set shell := ["bash", "-c"]',
    'version := "1"',
    'alias t := test',
    '',
    '# Build it',
    '[private]',
    'build target="x":',
    '  cargo build',
    '@test *args: build',
    '  cargo test',
    '',
  ].join('\n');

  it('passes recipes and aliases, fails missing recipes', async () => {
    const rs = await run({ justfile: JUSTFILE }, [
      task('just', 'build'),
      task('just', 't'),
      task('just', 'tests'),
      task('just', 'version'),
    ]);
    expect(rs.map((r) => r.status)).toEqual(['pass', 'pass', 'fail', 'fail']);
    expect(rs[2]?.finding?.message).toBe(
      'Recipe `tests` is not defined in `justfile` (did you mean `test`?)',
    );
  });

  it('is unknown with imports or modules, and finds the justfile above the doc', async () => {
    expect(justRecipes('import "other.just"\nbuild:\n', 'justfile').open).toBeDefined();
    expect(justRecipes('mod db\n', 'justfile').open).toBeDefined();
    const rs = await run({ '.justfile': 'build:\n' }, [task('just', 'build', {}, 'docs/a.md')]);
    expect(rs[0]?.status).toBe('pass');
  });
});

describe('mise', () => {
  const files = {
    'mise.toml': '[tasks.build]\nrun = "x"\nalias = ["b"]\n[tasks]\n"lint:fix" = "y"\n',
    'mise-tasks/db/seed.sh': '#!/bin/sh\n',
    'mise-tasks/db/_default': '#!/bin/sh\n',
    'app/mise.toml': '[tasks.serve]\nrun = "z"\n',
  };

  it('passes TOML tasks, aliases and file tasks', async () => {
    const rs = await run(files, [
      task('mise', 'build'),
      task('mise', 'b'),
      task('mise', 'lint:fix'),
      task('mise', 'db:seed'),
      task('mise', 'db'),
    ]);
    expect(rs.map((r) => r.status)).toEqual(['pass', 'pass', 'pass', 'pass', 'pass']);
  });

  it('merges parent configs and keeps subdir tasks out of the root', async () => {
    const rs = await run(files, [
      task('mise', 'serve', {}, 'app/README.md'),
      task('mise', 'build', {}, 'app/README.md'),
      task('mise', 'serve'),
      task('mise', 'biuld'),
    ]);
    expect(verdicts(rs)).toEqual([
      ['serve', 'pass', undefined],
      ['build', 'pass', undefined],
      ['serve', 'unknown', 'defined in `app/mise.toml`; may be run from there'],
      ['biuld', 'fail', 'Task `biuld` is not defined in `mise.toml` (did you mean `build`?)'],
    ]);
  });

  it('is unknown with task includes, a broken config or no config', async () => {
    const inc = await run({ 'mise.toml': '[task_config]\nincludes = ["tasks"]\n' }, [
      task('mise', 'x'),
    ]);
    expect(inc[0]?.status).toBe('unknown');
    const broken = await run({ 'mise.toml': '[tasks\n' }, [task('mise', 'x')]);
    expect(broken[0]?.reason).toBe('`mise.toml` does not parse');
    expect((await run({}, [task('mise', 'x')]))[0]?.reason).toBe('no mise config');
  });
});

describe('cargo', () => {
  const files = {
    'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\nexclude = ["crates/old"]\n',
    'crates/api/Cargo.toml': [
      '[package]',
      'name = "api"',
      '[dependencies]',
      'serde = "1"',
      'otel = { version = "1", optional = true }',
      'tls-lib = { version = "1", optional = true }',
      '[features]',
      'metrics = []',
      'tls = ["dep:tls-lib"]',
      '[[example]]',
      'name = "demo"',
      '',
    ].join('\n'),
    'crates/api/src/main.rs': '',
    'crates/api/src/bin/worker.rs': '',
    'crates/api/src/bin/admin/main.rs': '',
    'crates/core/Cargo.toml': '[package]\nname = "core"\n',
    'crates/core/src/lib.rs': '',
    'crates/old/Cargo.toml': '[package]\nname = "old"\n',
    'Cargo.lock': '[[package]]\nname = "api"\n\n[[package]]\nname = "serde"\n',
  };
  const cargo = (value: string, target: string, extra: Record<string, string> = {}) =>
    task('cargo', value, { target, ...extra });

  it('checks packages against the workspace members', async () => {
    const rs = await run(files, [
      cargo('api', 'package'),
      cargo('serde', 'package'),
      cargo('cor', 'package'),
      cargo('old', 'package'),
    ]);
    expect(verdicts(rs)).toEqual([
      ['api', 'pass', undefined],
      ['serde', 'unknown', 'a dependency, not a workspace member'],
      [
        'cor',
        'fail',
        'Package `cor` is not defined in the Cargo workspace (`Cargo.toml`) (did you mean `core`?)',
      ],
      ['old', 'fail', 'Package `old` is not defined in the Cargo workspace (`Cargo.toml`)'],
    ]);
  });

  it('checks binaries, examples and features', async () => {
    const rs = await run(files, [
      cargo('api', 'bin'),
      cargo('worker', 'bin'),
      cargo('admin', 'bin'),
      cargo('workers', 'bin'),
      cargo('demo', 'example'),
      cargo('metrics', 'feature', { package: 'api' }),
      cargo('otel', 'feature', { package: 'api' }),
      cargo('tls-lib', 'feature', { package: 'api' }),
      cargo('metrics', 'feature'),
      cargo('x', 'bin', { package: 'missing' }),
    ]);
    expect(verdicts(rs)).toEqual([
      ['api', 'pass', undefined],
      ['worker', 'pass', undefined],
      ['admin', 'pass', undefined],
      [
        'workers',
        'fail',
        'Binary `workers` is not defined in the Cargo workspace (`Cargo.toml`) (did you mean `worker`?)',
      ],
      ['demo', 'pass', undefined],
      ['metrics', 'pass', undefined],
      ['otel', 'pass', undefined],
      ['tls-lib', 'fail', 'Feature `tls-lib` is not defined in package `api`'],
      ['metrics', 'unknown', 'no single package selected'],
      ['x', 'unknown', 'package `missing` not found'],
    ]);
  });

  it('checks a single package from its own dir', async () => {
    const one = {
      'Cargo.toml': '[package]\nname = "tool"\n[features]\nfast = []\n',
      'src/main.rs': '',
    };
    const rs = await run(one, [
      cargo('fast', 'feature'),
      cargo('slow', 'feature'),
      cargo('tool', 'bin'),
    ]);
    expect(rs.map((r) => r.status)).toEqual(['pass', 'fail', 'pass']);
  });

  it('fails a package name without a lockfile only when it is near a member', async () => {
    const one = {
      'Cargo.toml': '[workspace]\nmembers = ["api"]\n',
      'api/Cargo.toml': '[package]\nname = "api"\n',
    };
    const rs = await run(one, [cargo('apii', 'package'), cargo('tokio-util', 'package')]);
    expect(verdicts(rs)).toEqual([
      [
        'apii',
        'fail',
        'Package `apii` is not defined in the Cargo workspace (`Cargo.toml`) (did you mean `api`?)',
      ],
      ['tokio-util', 'unknown', 'no Cargo.lock; may be a transitive dependency'],
    ]);
  });

  it('is unknown without a manifest or with one that does not parse', async () => {
    expect((await run({}, [cargo('api', 'package')]))[0]?.reason).toBe('no Cargo.toml');
    const rs = await run({ 'Cargo.toml': '[package\n' }, [cargo('api', 'package')]);
    expect(rs[0]?.status).toBe('unknown');
  });
});

describe('deno', () => {
  it('reads jsonc tasks, package.json scripts and workspace members', async () => {
    const files = {
      'deno.jsonc': '{\n  // tasks\n  "workspace": ["./pkg"],\n  "tasks": { "dev": "x", },\n}\n',
      'package.json': '{"scripts":{"lint":"x"}}',
      'pkg/deno.json': '{"tasks":{"member":"y"}}',
    };
    const rs = await run(files, [
      task('deno', 'dev'),
      task('deno', 'lint'),
      task('deno', 'member'),
      task('deno', 'dev', {}, 'pkg/README.md'),
      task('deno', 'deb'),
    ]);
    expect(verdicts(rs)).toEqual([
      ['dev', 'pass', undefined],
      ['lint', 'pass', undefined],
      ['member', 'unknown', 'defined in `pkg/deno.json`; may be run from there'],
      ['dev', 'pass', undefined],
      ['deb', 'fail', 'Task `deb` is not defined in `deno.jsonc` (did you mean `dev`?)'],
    ]);
  });

  it('strips comments and trailing commas outside strings only', () => {
    expect(JSON.parse(stripJsonc('{"a": "// not a comment", /* x */ "b": [1,],}'))).toEqual({
      a: '// not a comment',
      b: [1],
    });
  });
});

describe('uv and poetry', () => {
  it('passes project scripts and never fails other names', async () => {
    const files = {
      'pyproject.toml':
        '[project]\nname = "app"\n[project.scripts]\nserve = "app:main"\n[tool.poetry.scripts]\nseed = "app:seed"\n',
    };
    const rs = await run(files, [
      task('uv', 'serve'),
      task('poetry', 'seed'),
      task('uv', 'pytest'),
    ]);
    expect(verdicts(rs)).toEqual([
      ['serve', 'pass', undefined],
      ['seed', 'pass', undefined],
      ['pytest', 'unknown', 'may be a dependency or a command on PATH'],
    ]);
  });
});

describe('npm scripts next to tool claims', () => {
  it('keeps the order of mixed claims', async () => {
    const files = { 'package.json': '{"scripts":{"build":"x"}}', Makefile: 'test:\n' };
    const repo = makeTmpRepo(files);
    cleanups.push(repo.cleanup);
    const index = makeIndex({
      files: Object.keys(files),
      root: repo.dir,
      packages: [{ dir: '', scripts: { build: 'x' } }],
    });
    const rs = await scriptsCheck.run(
      [task('make', 'test'), task('npm', 'build'), task('make', 'nope'), task('npm', 'nope')],
      makeCtx(index),
    );
    expect(rs.map((r) => [r.claim.meta?.pm, r.claim.value, r.status])).toEqual([
      ['make', 'test', 'pass'],
      ['npm', 'build', 'pass'],
      ['make', 'nope', 'fail'],
      ['npm', 'nope', 'fail'],
    ]);
  });
});

describe('regolith', () => {
  const config = JSON.stringify({
    name: 'demo',
    packs: { behaviorPack: './packs/BP', resourcePack: './packs/RP' },
    regolith: {
      dataPath: './packs/data',
      filterDefinitions: { texture_list: { url: 'example/filters' }, lint: { runWith: 'shell' } },
      profiles: { default: { filters: [{ filter: 'texture_list' }] }, build: { filters: [] } },
    },
  });
  const regolith = (
    value: string,
    target: string,
    extra: Record<string, string> = {},
    file = 'CLAUDE.md',
  ) => task('regolith', value, { target, ...extra }, file);

  it('checks profiles and filters of the project config', async () => {
    const rs = await run({ 'config.json': config }, [
      regolith('build', 'profile'),
      regolith('biuld', 'profile'),
      regolith('lint', 'filter'),
      regolith('texture_lst', 'filter'),
    ]);
    expect(verdicts(rs)).toEqual([
      ['build', 'pass', undefined],
      [
        'biuld',
        'fail',
        'Profile `biuld` is not defined in the profiles of `config.json` (did you mean `build`?)',
      ],
      ['lint', 'pass', undefined],
      [
        'texture_lst',
        'fail',
        'Filter `texture_lst` is not defined in the filter definitions of `config.json` (did you mean `texture_list`?)',
      ],
    ]);
  });

  it('fails a name in prose only with a near match', async () => {
    const rs = await run({ 'config.json': config }, [
      regolith('texture_lists', 'filter', { prose: 'true' }),
      regolith('eslint', 'filter', { prose: 'true' }),
      regolith('default', 'profile', { prose: 'true' }),
    ]);
    expect(rs.map((r) => r.status)).toEqual(['fail', 'unknown', 'pass']);
  });

  it('finds the project above the doc or the only one in the repo', async () => {
    const files = { 'addon/config.json': config, 'other/config.json': '{"name":"not regolith"}' };
    const rs = await run(files, [
      regolith('build', 'profile', {}, 'addon/docs/a.md'),
      regolith('build', 'profile'),
      regolith('nope', 'profile', { dir: 'other' }),
    ]);
    expect(verdicts(rs)).toEqual([
      ['build', 'pass', undefined],
      ['build', 'pass', undefined],
      ['nope', 'unknown', 'no Regolith config.json'],
    ]);
  });

  it('is unknown with two projects and no way to choose, or no project', async () => {
    const two = { 'a/config.json': config, 'b/config.json': config };
    expect((await run(two, [regolith('x', 'profile')]))[0]?.status).toBe('unknown');
    expect((await run({}, [regolith('x', 'filter', { prose: 'true' })]))[0]?.reason).toBe(
      'no Regolith config.json',
    );
  });
});
