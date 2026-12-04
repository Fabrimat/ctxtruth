import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { checks as builtins } from './checks/index.js';
import { AGENT_TARGETS, DEFAULT_TARGETS, loadConfig, type Config } from './config/index.js';
import { buildRepoIndex, historyOf, matchesAny, siteOf } from './index/index.js';
import { parseMarkdown, type ParseOptions } from './parse/index.js';
import type { IgnoreRegion } from './parse/markers.js';
import { changedOnly, classify, ENVIRONMENT_CHECKS, renamed } from './compare.js';
import { changedFiles, resolveBase } from './git/diff.js';
import { withWorktree } from './git/worktree.js';
import { buildReport } from './report/index.js';
import type { LlmProvider } from './llm/provider.js';
import type {
  Check,
  CheckResult,
  Claim,
  Comparison,
  LlmTotals,
  RepoIndex,
  Report,
  Skipped,
} from './types.js';

export interface LlmOptions {
  enabled: true;
  /** Propose rewrites for the findings (`--fix`). */
  fix: boolean;
  /** Write the proposed rewrites as a patch to this file (`--patch`). */
  patch?: string;
  maxCost?: number | 'unlimited';
  scope?: 'changed' | 'all';
  /** Directory to write prompts and responses to (`--llm-dump`, debugging). */
  dump?: string;
  /** Use this provider instead of the configured one (tests and programmatic use). */
  provider?: LlmProvider;
  /** Environment the provider reads its API key from. Defaults to the process environment. */
  env?: NodeJS.ProcessEnv;
}

export interface CheckOptions {
  /** Repository root. */
  root: string;
  /** Narrow the scan to these files or directories (relative to `cwd`). */
  paths?: string[];
  /** Explicit config file, resolved against `root`. */
  configPath?: string;
  /** Base for relative `paths`. Defaults to the process working directory. */
  cwd?: string;
  /** Git ref to compare with (required by `changedOnly` and `newOnly`). */
  base?: string;
  /**
   * Only keep claims in docs changed since `base`, or whose resolved files changed. A speed filter
   * that trades recall; `newOnly` is the precision mode.
   */
  changedOnly?: boolean;
  /** Only report failures that are new since `base` (runs a second check on the base commit). */
  newOnly?: boolean;
  /** The repository is untrusted: never import its config or plugin code. */
  untrusted?: boolean;
  /** Run only these checks (built-in or plugin ids); the others are off for this run. */
  checks?: string[];
  /** Skip the checks that load the TypeScript compiler (`symbols`, `snippets`). */
  fast?: boolean;
  /** Model-judged checks (`--llm`). Absent: no model is called and no SDK is loaded. */
  llm?: LlmOptions;
  /** Receives non-fatal configuration warnings (e.g. a rule for a plugin that is not loaded). */
  onWarning?: (message: string) => void;
}

/** The config with its plugins loaded: the checks to run and how to parse the docs. */
export interface Loaded {
  /** Plugin rules are filled with each check's default severity. */
  config: Config;
  /** Built-in checks, then plugin checks in config order. */
  checks: Check[];
  parse: ParseOptions;
}

const regions = (list: readonly { begin: string; end: string }[]): IgnoreRegion[] =>
  list.map((r) => ({ begin: new RegExp(r.begin), end: new RegExp(r.end) }));

/** Loads the config and its plugins (none when untrusted) once, for every commit a run visits. */
export async function load(
  root: string,
  opts: Pick<CheckOptions, 'configPath' | 'untrusted' | 'onWarning'>,
): Promise<Loaded> {
  const untrusted = opts.untrusted === true;
  const { config, path, warnings } = await loadConfig(root, opts.configPath, { untrusted });
  for (const w of warnings) opts.onWarning?.(w);
  const checks = [...builtins];
  const parse: ParseOptions = { prose: config.prose, ignoreRegions: regions(config.ignoreRegions) };
  const rules = { ...config.rules };
  if (config.plugins.length > 0 && !untrusted) {
    // Only taken when plugins are configured, so a plain run imports no plugin code.
    const { loadPlugins } = await import('./plugin/load.js');
    const { adapt } = await import('./plugin/adapter.js');
    const plugins = await loadPlugins(config, root, path);
    const pluginChecks = plugins.flatMap((p) => p.plugin.checks);
    parse.matchers = pluginChecks;
    parse.ignoreRegions = regions([
      ...config.ignoreRegions,
      ...plugins.flatMap((p) => p.plugin.ignoreRegions ?? []),
    ]);
    for (const { plugin, options } of plugins) {
      for (const c of plugin.checks) {
        rules[c.id] ??= c.defaultSeverity ?? 'warning';
        checks.push(adapt(plugin.name, c, options));
      }
    }
  }
  if (!untrusted) {
    const known = new Set(checks.map((c) => c.id));
    for (const id of Object.keys(rules)) {
      if (id.includes('/') && !known.has(id)) {
        opts.onWarning?.(`rule \`${id}\` names a check that no loaded plugin provides`);
      }
    }
  }
  return { config: { ...config, rules }, checks, parse };
}

async function toolVersion(): Promise<string> {
  const url = new URL('../package.json', import.meta.url);
  const pkg = JSON.parse(await readFile(url, 'utf8')) as { version: string };
  return pkg.version;
}

/** Root-relative POSIX prefix for a CLI path argument; '' means the whole repo. */
function toPrefix(root: string, cwd: string, arg: string): string {
  const rel = relative(root, isAbsolute(arg) ? arg : resolve(cwd, arg));
  return rel.split(sep).join('/').replace(/\/+$/, '');
}

interface RunOutput {
  results: CheckResult[];
  docFiles: string[];
  skipped: Skipped[];
}

/** Target docs in the index and the claims parsed from them. */
export async function collectClaims(
  index: RepoIndex,
  { config, parse }: Loaded,
  inScope: (doc: string) => boolean = () => true,
): Promise<{ claims: Claim[]; docFiles: string[]; skipped: Skipped[] }> {
  const matched = index.files.files
    .filter(
      (f) =>
        matchesAny(f, config.targets ?? DEFAULT_TARGETS) &&
        !matchesAny(f, config.ignore) &&
        inScope(f),
    )
    .sort();
  // Default targets only: the pages of a documentation site describe the users' projects, and
  // historical records (decisions, release notes) the code as it was.
  const skipped = new Map<string, Skipped>();
  const docFiles = matched.filter((f) => {
    if (config.targets !== undefined || matchesAny(f, AGENT_TARGETS)) return true;
    const site = siteOf(f, index.sites);
    const skip = site ? { dir: site.dir, reason: `${site.kind} site` } : historyOf(f);
    if (skip === undefined) return true;
    const key = `${skip.dir}\0${skip.reason}`;
    const s = skipped.get(key) ?? { ...skip, files: 0 };
    s.files++;
    skipped.set(key, s);
    return false;
  });
  const claims: Claim[] = [];
  const readable: string[] = [];
  for (const file of docFiles) {
    let text: string;
    try {
      text = await readFile(join(index.root, file), 'utf8');
    } catch {
      continue; // a dangling symlink or an unreadable file: nothing to check
    }
    readable.push(file);
    claims.push(...parseMarkdown(text, file, parse));
  }
  return { claims, docFiles: readable, skipped: [...skipped.values()] };
}

/** Runs every enabled check on `claims`, which may come from another commit than `index`. */
export async function evaluate(
  claims: readonly Claim[],
  index: RepoIndex,
  { config, checks }: Loaded,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const c of checks) {
    const level = config.rules[c.id];
    if (level === undefined || level === 'off') continue;
    // A custom claim belongs to the plugin check that matched it.
    const mine = claims.filter(
      (claim) =>
        c.kinds.includes(claim.kind) && (claim.kind !== 'custom' || claim.meta?.['check'] === c.id),
    );
    if (mine.length > 0) results.push(...(await c.run(mine, { index, severity: level })));
  }
  return results;
}

/** One full check of the repository at `root` with an already-loaded config. */
async function runOnce(
  root: string,
  loaded: Loaded,
  inScope: (doc: string) => boolean,
  depsRoot?: string,
): Promise<RunOutput> {
  const index = await buildRepoIndex(root, depsRoot);
  if (depsRoot !== undefined && index.files.files.length === 0) {
    throw new Error(`the base checkout at ${root} lists no files`);
  }
  const { claims, docFiles, skipped } = await collectClaims(index, loaded, inScope);
  return { results: await evaluate(claims, index, loaded), docFiles, skipped };
}

export interface CheckOutput {
  report: Report;
  config: Config;
  /** Rule descriptions of the plugin checks, for SARIF. */
  descriptions: Record<string, string>;
}

/** Checks that load the TypeScript compiler; `--fast` skips them. */
export const SLOW_CHECKS: readonly string[] = ['symbols', 'snippets'];

/** Turns off the checks `--checks` leaves out and, with `--fast`, the slow ones. */
export function selectChecks(loaded: Loaded, opts: Pick<CheckOptions, 'checks' | 'fast'>): Loaded {
  if (opts.checks === undefined && !opts.fast) return loaded;
  const known = [...loaded.checks.map((c) => c.id), 'semantic'];
  for (const id of opts.checks ?? []) {
    if (!known.includes(id))
      throw new Error(`unknown check \`${id}\` (known: ${known.join(', ')})`);
  }
  const rules = { ...loaded.config.rules };
  for (const id of known) {
    const left = opts.checks !== undefined && !opts.checks.includes(id);
    if (left || (opts.fast && SLOW_CHECKS.includes(id))) rules[id] = 'off';
  }
  return { ...loaded, config: { ...loaded.config, rules } };
}

export async function check(opts: CheckOptions): Promise<CheckOutput> {
  return checkLoaded(opts, selectChecks(await load(resolve(opts.root), opts), opts));
}

/** `check` with an already-loaded config (blame reuses it for its probes). */
export async function checkLoaded(opts: CheckOptions, loaded: Loaded): Promise<CheckOutput> {
  const compare = opts.changedOnly === true || opts.newOnly === true;
  if (compare && opts.base === undefined) {
    throw new Error('--changed-only and --new-only need a base ref (--base <ref>)');
  }
  const semantic = opts.llm !== undefined && loaded.config.rules.semantic !== 'off';
  if (opts.llm !== undefined && !semantic) {
    opts.onWarning?.('--llm: rule `semantic` is off, so no section is judged');
  }
  const llmScope = opts.llm?.scope ?? loaded.config.llm.scope;
  if (semantic && llmScope === 'changed' && opts.base === undefined) {
    throw new Error(
      '--llm judges the sections changed since a base ref: pass --base <ref>, or --llm-scope all',
    );
  }
  const started = performance.now();
  const root = resolve(opts.root);
  const { config } = loaded;
  const cwd = opts.cwd ?? process.cwd();
  const prefixes = (opts.paths ?? []).map((p) => toPrefix(root, cwd, p));
  const inScope = (f: string): boolean =>
    prefixes.length === 0 || prefixes.some((p) => p === '' || f === p || f.startsWith(`${p}/`));

  // --base alone is inert: git is only touched when a comparison or --llm asks for it.
  const ref = compare || semantic ? opts.base : undefined;
  const base = ref === undefined ? undefined : await resolveBase(root, ref);
  const diff = base === undefined ? undefined : await changedFiles(root, base.sha);

  const head = await runOnce(root, loaded, inScope);
  let { results, docFiles } = head;
  const all = { results, docFiles };
  let comparison: Comparison | undefined;

  if (base !== undefined && diff !== undefined) {
    const baseResults = opts.newOnly
      ? await withWorktree(root, base.sha, async (dir) => {
          // Scope base docs by their head path so a renamed doc is still compared.
          const baseScope = (f: string) => inScope(diff.renames.get(f) ?? f);
          const baseRoot = join(dir, base.prefix);
          // A root added by this change (e.g. a new package) had nothing at the base.
          if (!existsSync(baseRoot)) return [];
          const baseRun = await runOnce(baseRoot, loaded, baseScope, root);
          return baseRun.results.map((r) => renamed(r, diff.renames));
        })
      : undefined;
    if (opts.changedOnly) {
      results = changedOnly(results, baseResults ?? [], diff);
      const kept = new Set(results.map((r) => r.claim.file));
      docFiles = docFiles.filter((f) => kept.has(f) || diff.changed.has(f));
    }
    if (baseResults !== undefined) {
      const environment = new Set([
        ...ENVIRONMENT_CHECKS,
        ...loaded.checks.filter((c) => c.environment === true).map((c) => c.id),
      ]);
      comparison = {
        base: ref as string,
        baseSha: base.sha,
        ...classify(results, baseResults, diff, environment),
      };
    }
  }

  let llm: LlmTotals | undefined;
  if (semantic && opts.llm) {
    const { semantic: judge } = await import('./llm/semantic.js');
    const out = await judge({
      root,
      config,
      llm: opts.llm,
      results: all.results,
      docFiles: all.docFiles,
      ...(base !== undefined && diff !== undefined && { base: { sha: base.sha, diff } }),
      compared: opts.newOnly === true,
      ...(opts.onWarning && { onWarning: opts.onWarning }),
    });
    results = [...results, ...out.results];
    llm = out.totals;
  }

  const report = buildReport(results, docFiles, {
    toolVersion: await toolVersion(),
    durationMs: Math.round(performance.now() - started),
  });
  if (comparison !== undefined) report.comparison = comparison;
  if (llm !== undefined) report.llm = llm;
  if (head.skipped.length > 0) report.skipped = head.skipped;
  const descriptions = Object.fromEntries(
    loaded.checks.flatMap((c) => (c.description === undefined ? [] : [[c.id, c.description]])),
  );
  return { report, config, descriptions };
}
