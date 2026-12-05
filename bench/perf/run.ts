// Wall time and peak memory of `ctxtruth check`, overall and per check.
// Run with `pnpm build && node bench/perf/run.ts [--runs 5] [--cli dist/cli.js] [--json out.json] <repo dir>...`
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const CHECKS = ['paths', 'scripts', 'commands', 'symbols', 'snippets', 'versions'] as const;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    runs: { type: 'string', default: '5' },
    cli: { type: 'string', default: join(import.meta.dirname, '../../dist/cli.js') },
    json: { type: 'string' },
    'max-old-space-size': { type: 'string' },
    only: { type: 'string' },
  },
});
const runs = Number(values.runs);
const cli = resolve(values.cli);
if (positionals.length === 0 || !Number.isInteger(runs) || runs < 1) {
  console.error('usage: node bench/perf/run.ts [--runs n] [--cli path] [--json file] <repo>...');
  process.exit(2);
}

const tmp = mkdtempSync(join(tmpdir(), 'ctxtruth-bench-'));
// Prints the peak resident set size (KiB) of the measured process when it exits.
const hook = join(tmp, 'rss.mjs');
writeFileSync(
  hook,
  "process.on('exit', () => process.stderr.write(`\\n@@rss ${process.resourceUsage().maxRSS}\\n`));\n",
);

/** A config that turns every built-in check off except `only` (none: index and parse only). */
function configFor(only: string | undefined): string {
  const rules = Object.fromEntries(CHECKS.map((c) => [c, c === only ? 'error' : 'off']));
  const path = join(tmp, `config-${only ?? 'none'}.json`);
  writeFileSync(path, JSON.stringify({ rules, failOn: 'none' }));
  return path;
}

interface Sample {
  ms: number;
  rssMb: number;
  /** Exit code, or the signal that killed the process (e.g. `SIGABRT` when out of memory). */
  exit: number | string;
}

function once(root: string, extra: string[]): Sample {
  const node = ['--import', hook];
  if (values['max-old-space-size'])
    node.push(`--max-old-space-size=${values['max-old-space-size']}`);
  const started = performance.now();
  const r = spawnSync(
    process.execPath,
    [...node, cli, 'check', '--root', root, '--format', 'json', '--untrusted', ...extra],
    { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 },
  );
  const ms = performance.now() - started;
  const rss = /@@rss (\d+)/.exec(r.stderr ?? '');
  return { ms, rssMb: rss ? Number(rss[1]) / 1024 : NaN, exit: r.status ?? r.signal ?? 'unknown' };
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};

interface Row {
  repo: string;
  variant: string;
  ms: number;
  rssMb: number;
  /** Exit codes seen: 0/1 are normal, anything else (e.g. a crash) is reported as-is. */
  exits: (number | string)[];
}

function measure(root: string, variant: string, extra: string[]): Row {
  once(root, extra); // warm-up: file cache, compile cache
  const samples = Array.from({ length: runs }, () => once(root, extra));
  return {
    repo: basename(root),
    variant,
    ms: Math.round(median(samples.map((s) => s.ms))),
    rssMb: Math.round(median(samples.map((s) => s.rssMb))), // NaN when the process crashed
    exits: [...new Set(samples.map((s) => s.exit))],
  };
}

const variants: [string, string[]][] = [
  ['full', ['--fail-on', 'none']],
  // `--fast` exists from the performance work on; an older build exits 2 here.
  ['fast', ['--fail-on', 'none', '--fast']],
  ['index + parse', ['--config', configFor(undefined)]],
  ...CHECKS.map((c): [string, string[]] => [c, ['--config', configFor(c)]]),
];
const only = values.only?.split(',');

const rows: Row[] = [];
try {
  for (const dir of positionals) {
    const root = resolve(dir);
    for (const [variant, extra] of variants) {
      if (only && !only.includes(variant)) continue;
      const row = measure(root, variant, extra);
      rows.push(row);
      const crash = row.exits.some((e) => e !== 0 && e !== 1) ? ` exit ${row.exits.join('/')}` : '';
      console.error(`${row.repo} ${variant}: ${row.ms} ms, ${row.rssMb} MB${crash}`);
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log('| repo | variant | wall (ms) | peak RSS (MB) | exit |');
console.log('| ---- | ------- | --------: | ------------: | ---- |');
for (const r of rows) {
  console.log(`| ${r.repo} | ${r.variant} | ${r.ms} | ${r.rssMb} | ${r.exits.join('/')} |`);
}
if (values.json) writeFileSync(values.json, `${JSON.stringify(rows, null, 2)}\n`);
