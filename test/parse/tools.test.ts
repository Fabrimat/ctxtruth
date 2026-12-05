import { describe, expect, it } from 'vitest';
import { parseMarkdown } from '../../src/parse/index.js';
import { fenced } from './helpers.js';

const fromLine = (line: string) =>
  parseMarkdown(fenced('sh', line), 'AGENTS.md').map(({ kind, value, meta }) => ({
    kind,
    value,
    ...(meta && { meta }),
  }));

const script = (value: string, meta: Record<string, string>) => ({ kind: 'script', value, meta });
const command = (value: string) => ({ kind: 'command', value });
const path = (value: string, meta?: Record<string, string>) => ({
  kind: 'path',
  value,
  ...(meta && { meta }),
});

// A tool line without a checkable name stays a command claim, as for any other binary.
describe('mise', () => {
  it.each([
    ['mise run build', [script('build', { pm: 'mise' })]],
    ['mise r lint:fix', [script('lint:fix', { pm: 'mise' })]],
    ['mise tasks run test', [script('test', { pm: 'mise' })]],
    ['mise run -C app dev', [script('dev', { pm: 'mise', dir: 'app' })]],
    ['mise run //packages/api:build', [command('mise')]],
    ['mise run "lint:*"', [command('mise')]],
    ['mise install', [command('mise')]],
    ['mise build', [command('mise')]],
  ])('%s', (line, expected) => {
    expect(fromLine(line)).toEqual(expected);
  });
});

describe('make', () => {
  it.each([
    ['make build', [script('build', { pm: 'make' })]],
    ['make -j4 test', [script('test', { pm: 'make' })]],
    ['make build DEBUG=1', [script('build', { pm: 'make' })]],
    ['make -C app test', [script('test', { pm: 'make', dir: 'app' })]],
    ['make -f other.mk build', [command('make')]],
    ['make -j 4 build', [command('make')]],
    ['make', [command('make')]],
  ])('%s', (line, expected) => {
    expect(fromLine(line)).toEqual(expected);
  });
});

describe('just', () => {
  it.each([
    ['just test', [script('test', { pm: 'just' })]],
    ['just build release', [script('build', { pm: 'just' })]],
    ['just db::migrate', [command('just')]],
    ['just --justfile other.just test', [command('just')]],
  ])('%s', (line, expected) => {
    expect(fromLine(line)).toEqual(expected);
  });
});

describe('cargo', () => {
  it.each([
    ['cargo run -p api', [script('api', { pm: 'cargo', target: 'package' })]],
    ['cargo run --package=api', [script('api', { pm: 'cargo', target: 'package' })]],
    ['cargo run --bin worker', [script('worker', { pm: 'cargo', target: 'bin' })]],
    [
      'cargo run -p api --bin worker',
      [
        script('api', { pm: 'cargo', target: 'package' }),
        script('worker', { pm: 'cargo', target: 'bin', package: 'api' }),
      ],
    ],
    [
      'cargo test --release -F metrics,tls',
      [
        script('metrics', { pm: 'cargo', target: 'feature' }),
        script('tls', { pm: 'cargo', target: 'feature' }),
      ],
    ],
    ['cargo test --workspace --features metrics', [command('cargo')]],
    ['cargo run --example demo', [script('demo', { pm: 'cargo', target: 'example' })]],
    ['cargo install --path crates/cli', [path('crates/cli', { shape: 'weak' })]],
    ['cargo build -p serde@1.0', [command('cargo')]],
    ['cargo build --target x86_64-unknown-linux-gnu -p api', [command('cargo')]],
    ['cargo test -p api/feature', [command('cargo')]],
    ['cargo fmt', [command('cargo')]],
  ])('%s', (line, expected) => {
    expect(fromLine(line)).toEqual(expected);
  });
});

describe('go', () => {
  it.each([
    ['go run ./cmd/api', [path('./cmd/api')]],
    ['go test ./internal/store/...', [path('./internal/store')]],
    ['go build -o bin/x ./cmd/x', [path('./cmd/x')]],
    ['go run ./cmd/api ./config.yaml', [path('./cmd/api')]],
    ['go test ./...', [command('go')]],
    ['go run .', [command('go')]],
    ['go install github.com/acme/tool@latest', [command('go')]],
    ['go mod tidy', [command('go')]],
  ])('%s', (line, expected) => {
    expect(fromLine(line)).toEqual(expected);
  });
});

describe('uv, poetry and deno', () => {
  it.each([
    ['uv run serve', [script('serve', { pm: 'uv' })]],
    ['poetry run serve', [script('serve', { pm: 'poetry' })]],
    ['uv run scripts/seed.py', [path('scripts/seed.py', { shape: 'weak' })]],
    ['uv run --with rich serve', [script('serve', { pm: 'uv' })]],
    ['uv run python -m app', [command('uv')]],
    ['uv sync', [command('uv')]],
    ['deno task dev', [script('dev', { pm: 'deno' })]],
    ['deno task -r build', [command('deno')]],
    ['deno run --allow-net src/main.ts', [path('src/main.ts')]],
    ['deno run -A jsr:@std/http/file-server', [command('deno')]],
  ])('%s', (line, expected) => {
    expect(fromLine(line)).toEqual(expected);
  });
});

describe('inline code', () => {
  it('extracts tool claims from inline commands', () => {
    const claims = parseMarkdown('Run `make test` or `cargo run -p api`.', 'README.md');
    expect(claims.map((c) => [c.kind, c.value, c.col])).toEqual([
      ['script', 'test', 11],
      ['script', 'api', 34],
    ]);
  });

  it('leaves a lone tool name alone', () => {
    expect(parseMarkdown('Install `make` first.', 'README.md')).toEqual([]);
  });

  it('follows cd in a fence', () => {
    const claims = parseMarkdown(fenced('sh', 'cd app', 'make test'), 'README.md');
    expect(claims.map((c) => c.meta)).toEqual([{ pm: 'make', dir: 'app', cd: 'true' }]);
  });
});

describe('regolith', () => {
  it.each([
    ['regolith run build', [script('build', { pm: 'regolith', target: 'profile' })]],
    ['regolith watch', [command('regolith')]],
    ['regolith watch dev', [script('dev', { pm: 'regolith', target: 'profile' })]],
    ['regolith apply-filter fmt', [script('fmt', { pm: 'regolith', target: 'filter' })]],
    ['regolith install system_template', [command('regolith')]],
  ])('%s', (line, expected) => {
    expect(fromLine(line)).toEqual(expected);
  });

  it('reads lowercase filter and profile names in prose', () => {
    const md =
      'The `texture_list` filter runs in the `build` profile, unlike `PromptBuilder` filter.';
    expect(parseMarkdown(md, 'CLAUDE.md').map((c) => [c.kind, c.value, c.meta])).toEqual([
      ['script', 'texture_list', { pm: 'regolith', target: 'filter', prose: 'true' }],
      ['script', 'build', { pm: 'regolith', target: 'profile', prose: 'true' }],
      ['symbol', 'PromptBuilder', { shape: 'weak' }],
    ]);
  });
});
