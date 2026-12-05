import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { globToRegExp } from '../index/glob.js';
import type { CheckContext, CheckResult, Claim, FileIndex } from '../types.js';
import { closest, isRename } from '../util/distance.js';
import { docDir, fail, pass, unknown } from './result.js';

/** Package managers of `script` claims this module checks; the others are npm-style. */
export const TOOL_PMS: ReadonlySet<string> = new Set([
  'mise',
  'make',
  'just',
  'cargo',
  'uv',
  'poetry',
  'deno',
  'regolith',
]);

/**
 * The names a tool defines in one place. `open` says why the list may be incomplete (an include,
 * a pattern rule): a name missing from an open list is `unknown`, never a finding.
 */
interface Defined {
  /** Repo-relative file the names come from, for messages and `resolvedFiles`. */
  file: string;
  names: Set<string>;
  open?: string;
}

type Toml = Record<string, unknown>;

const isRecord = (v: unknown): v is Toml =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
const join = (dir: string, file: string): string => (dir ? `${dir}/${file}` : file);
const parent = (dir: string): string | undefined =>
  dir === '' ? undefined : docDir(dir) === dir ? '' : docDir(dir);

/** `dir` and its ancestors up to the root, nearest first. */
function upwards(dir: string): string[] {
  const out: string[] = [];
  for (let d: string | undefined = dir; d !== undefined; d = parent(d)) out.push(d);
  return out;
}

/** Per-run file reader and TOML/JSONC parser; nothing is kept across runs. */
class Reader {
  private readonly cache = new Map<string, Promise<string | undefined>>();
  private readonly memos = new Map<string, Promise<unknown>>();
  private toml?: Promise<(text: string) => unknown>;

  constructor(
    private readonly root: string,
    readonly files: FileIndex,
  ) {}

  /** Computes `fn` once per key and run. */
  memo<T>(key: string, fn: () => Promise<T>): Promise<T> {
    let p = this.memos.get(key) as Promise<T> | undefined;
    if (p === undefined) {
      p = fn();
      this.memos.set(key, p);
    }
    return p;
  }

  text(file: string): Promise<string | undefined> {
    let p = this.cache.get(file);
    if (p === undefined) {
      p = this.files.hasFile(file)
        ? readFile(posix.join(this.root, file), 'utf8').catch(() => undefined)
        : Promise.resolve(undefined);
      this.cache.set(file, p);
    }
    return p;
  }

  /** Parsed TOML, `null` when the file exists but does not parse, undefined when it is missing. */
  async parseToml(file: string): Promise<Toml | null | undefined> {
    const text = await this.text(file);
    if (text === undefined) return undefined;
    this.toml ??= import('smol-toml').then((m) => m.parse);
    try {
      const doc = (await this.toml)(text);
      return isRecord(doc) ? doc : null;
    } catch {
      return null;
    }
  }

  async parseJsonc(file: string): Promise<Toml | null | undefined> {
    const text = await this.text(file);
    if (text === undefined) return undefined;
    try {
      const doc: unknown = JSON.parse(stripJsonc(text));
      return isRecord(doc) ? doc : null;
    } catch {
      return null;
    }
  }
}

/** Removes comments and trailing commas outside strings (deno.jsonc). */
export function stripJsonc(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (c === '"') {
      const start = i;
      for (i++; i < text.length && text.charAt(i) !== '"'; i++) if (text.charAt(i) === '\\') i++;
      out += text.slice(start, i + 1);
    } else if (c === '/' && text.charAt(i + 1) === '/') {
      while (i < text.length && text.charAt(i) !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text.charAt(i + 1) === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 1;
    } else out += c;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

/* ---------- make ---------- */

const MAKEFILES = ['GNUmakefile', 'makefile', 'Makefile'];

/** Rule targets of a Makefile; includes, pattern rules and computed targets make it open. */
export function makeTargets(text: string, file: string): Defined {
  const names = new Set<string>();
  let open: string | undefined;
  const lines = text.replace(/\\\r?\n/g, ' ').split(/\r?\n/);
  let define = false;
  for (const raw of lines) {
    if (define) {
      if (/^\s*endef\b/.test(raw)) define = false;
      continue;
    }
    if (raw.startsWith('\t')) continue; // a recipe line
    const line = raw.replace(/(^|[^\\])#.*$/, '$1');
    if (/^\s*(?:override\s+|export\s+)?define\b/.test(line)) {
      define = true;
      continue;
    }
    if (/^\s*-?(?:include|sinclude)\s/.test(line)) open ??= 'includes other makefiles';
    // `$(foreach s,$(SVCS),$(eval $(call RULE,$(s))))` defines rules no line shows.
    if (/^\s*\$[({]/.test(line)) open ??= 'generates rules with make functions';
    const rule = /^([^\s=:#][^=:#]*?)\s*(?:::(?!=)|&:|:(?![:=]))(.*)$/.exec(line);
    if (!rule) continue;
    const targets = (rule[1] as string).split(/\s+/).filter(Boolean);
    for (const t of targets) {
      if (t.includes('%')) open ??= 'has pattern rules';
      else if (t.includes('$')) open ??= 'has computed targets';
      else if (t === '.DEFAULT') open ??= 'has a .DEFAULT rule';
      else if (t === '.PHONY') {
        for (const p of (rule[2] as string).split(/\s+/)) if (/^[^$%]+$/.test(p)) names.add(p);
      } else if (!/^\.[A-Z_]+$/.test(t)) names.add(t);
    }
  }
  return { file, names, ...(open !== undefined && { open }) };
}

/* ---------- just ---------- */

const JUSTFILE = /^\.?justfile$/i;

export function justRecipes(text: string, file: string): Defined {
  const names = new Set<string>();
  let open: string | undefined;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s/.test(raw) || raw.startsWith('#') || raw.startsWith('[')) continue;
    const line = raw.replace(/\s+#.*$/, '');
    if (/^(?:import|mod)\??\s/.test(line) || /^!include\s/.test(line)) {
      open ??= 'imports other justfiles';
      continue;
    }
    if (/^set\s+fallback\b(?!\s*:=\s*false)/.test(line)) {
      open ??= 'falls back to a parent justfile';
      continue;
    }
    const alias = /^alias\s+([A-Za-z_][\w-]*)\s*:=/.exec(line);
    if (alias) {
      names.add(alias[1] as string);
      continue;
    }
    if (/^(?:export\s+|set\s+)?[A-Za-z_][\w-]*\s*:=/.test(line)) continue; // an assignment
    const recipe = /^@?([A-Za-z_][\w-]*)\b[^:]*:(?!=)/.exec(line);
    if (recipe) names.add(recipe[1] as string);
  }
  return { file, names, ...(open !== undefined && { open }) };
}

/* ---------- mise ---------- */

const MISE_FILES = [
  'mise.toml',
  '.mise.toml',
  'mise.local.toml',
  '.mise.local.toml',
  'mise/config.toml',
  '.mise/config.toml',
  '.config/mise.toml',
  '.config/mise/config.toml',
];
const MISE_ENV_FILE = /^\.?mise\.[\w-]+\.toml$/;
const MISE_TASK_DIRS = [
  'mise-tasks',
  '.mise-tasks',
  'mise/tasks',
  '.mise/tasks',
  '.config/mise/tasks',
];

/** Tasks a mise config dir defines: TOML `[tasks]` (with aliases) and file tasks. */
function miseTasks(reader: Reader, dir: string): Promise<Defined | undefined> {
  return reader.memo(`mise:${dir}`, () => readMiseTasks(reader, dir));
}

async function readMiseTasks(reader: Reader, dir: string): Promise<Defined | undefined> {
  const names = new Set<string>();
  let open: string | undefined;
  const found: string[] = [];
  const prefix = dir ? `${dir}/` : '';
  const configs = [
    ...MISE_FILES.map((f) => join(dir, f)),
    ...reader.files.files.filter((f) => {
      if (!f.startsWith(prefix)) return false;
      const rel = f.slice(prefix.length);
      return (
        (!rel.includes('/') && MISE_ENV_FILE.test(rel) && !MISE_FILES.includes(rel)) ||
        /^\.config\/mise\/conf\.d\/[^/]+\.toml$/.test(rel)
      );
    }),
  ];
  for (const file of configs) {
    const doc = await reader.parseToml(file);
    if (doc === undefined) continue;
    if (doc === null) return { file, names, open: 'does not parse' };
    found.push(file);
    const taskConfig = doc.task_config;
    if (isRecord(taskConfig) && taskConfig.includes !== undefined) open ??= 'includes task files';
    const tasks = doc.tasks;
    if (!isRecord(tasks)) continue;
    for (const [name, task] of Object.entries(tasks)) {
      names.add(name);
      if (isRecord(task)) for (const a of strings(task.alias)) names.add(a);
    }
  }
  for (const tasksDir of MISE_TASK_DIRS.map((d) => join(dir, d))) {
    for (const f of reader.files.files) {
      if (!f.startsWith(`${tasksDir}/`)) continue;
      found.push(f);
      const rel = f.slice(tasksDir.length + 1).replace(/\.[^./]+$/, '');
      const parts = rel.split('/');
      // `db/_default` is the task `db`.
      if (parts.at(-1) === '_default') parts.pop();
      if (parts.length > 0) names.add(parts.join(':'));
    }
  }
  if (found.length === 0) return undefined;
  return { file: found[0] as string, names, ...(open !== undefined && { open }) };
}

/* ---------- cargo ---------- */

interface Crate {
  name: string;
  dir: string;
  bins: Set<string>;
  examples: Set<string>;
  features: Set<string>;
  deps: Set<string>;
  open?: string;
}

interface Workspace {
  file: string;
  crates: Crate[];
  /** The package at the manifest's own dir, when it is not a virtual workspace. */
  self?: Crate;
  open?: string;
  lockNames: Set<string>;
}

function targetNames(entries: unknown): { names: string[]; open: boolean } {
  const list = Array.isArray(entries) ? entries : [];
  const names = list.flatMap((e) => (isRecord(e) && typeof e.name === 'string' ? [e.name] : []));
  return { names, open: names.length !== list.length };
}

function depTables(doc: Toml): Toml[] {
  const out: Toml[] = [];
  for (const k of ['dependencies', 'dev-dependencies', 'build-dependencies']) {
    if (isRecord(doc[k])) out.push(doc[k]);
  }
  if (isRecord(doc.target)) {
    for (const t of Object.values(doc.target)) if (isRecord(t)) out.push(...depTables(t));
  }
  return out;
}

async function crateAt(reader: Reader, dir: string): Promise<Crate | null | undefined> {
  const doc = await reader.parseToml(join(dir, 'Cargo.toml'));
  if (doc === undefined) return undefined;
  if (doc === null || !isRecord(doc.package)) return doc === null ? null : undefined;
  const pkg = doc.package;
  if (typeof pkg.name !== 'string') return null;
  const files = reader.files.files;
  const under = (sub: string) => files.filter((f) => f.startsWith(`${join(dir, sub)}/`));
  const bins = new Set<string>();
  const examples = new Set<string>();
  let open: string | undefined;
  if (pkg.autobins !== false) {
    if (reader.files.hasFile(join(dir, 'src/main.rs'))) bins.add(pkg.name);
    for (const f of under('src/bin')) {
      const rel = f.slice(join(dir, 'src/bin').length + 1);
      const m = /^([^/]+)\.rs$/.exec(rel) ?? /^([^/]+)\/main\.rs$/.exec(rel);
      if (m) bins.add(m[1] as string);
    }
  }
  if (pkg.autoexamples !== false) {
    for (const f of under('examples')) {
      const rel = f.slice(join(dir, 'examples').length + 1);
      const m = /^([^/]+)\.rs$/.exec(rel) ?? /^([^/]+)\/main\.rs$/.exec(rel);
      if (m) examples.add(m[1] as string);
    }
  }
  const declaredBins = targetNames(doc.bin);
  const declaredExamples = targetNames(doc.example);
  for (const n of declaredBins.names) bins.add(n);
  for (const n of declaredExamples.names) examples.add(n);
  if (declaredBins.open || declaredExamples.open) open = 'has targets without a name';
  const features = new Set<string>(isRecord(doc.features) ? Object.keys(doc.features) : []);
  const explicit = new Set(
    [...(isRecord(doc.features) ? Object.values(doc.features) : [])]
      .flatMap(strings)
      .flatMap((v) => (v.startsWith('dep:') ? [v.slice(4)] : [])),
  );
  const deps = new Set<string>();
  for (const table of depTables(doc)) {
    for (const [name, spec] of Object.entries(table)) {
      deps.add(isRecord(spec) && typeof spec.package === 'string' ? spec.package : name);
      // An optional dependency is an implicit feature unless a feature names it as `dep:x`.
      if (isRecord(spec) && spec.optional === true && !explicit.has(name)) features.add(name);
    }
  }
  return { name: pkg.name, dir, bins, examples, features, deps, ...(open && { open }) };
}

async function cargoWorkspace(reader: Reader, from: string): Promise<Workspace | undefined> {
  // The nearest manifest, then the workspace root above it (or itself).
  const manifests = upwards(from).filter((d) => reader.files.hasFile(join(d, 'Cargo.toml')));
  if (manifests.length === 0) return undefined;
  let rootDir: string | undefined;
  for (const d of manifests) {
    const doc = await reader.parseToml(join(d, 'Cargo.toml'));
    if (doc === null)
      return {
        file: join(d, 'Cargo.toml'),
        crates: [],
        open: 'a manifest does not parse',
        lockNames: new Set(),
      };
    if (doc && isRecord(doc.workspace)) {
      rootDir = d;
      break;
    }
  }
  const nearest = manifests[0] as string;
  const file = join(rootDir ?? nearest, 'Cargo.toml');
  const crates: Crate[] = [];
  let open: string | undefined;
  const add = (c: Crate | null | undefined) => {
    if (c === null) open ??= 'a member manifest does not parse';
    else if (c !== undefined && !crates.some((x) => x.dir === c.dir)) crates.push(c);
  };
  if (rootDir === undefined) {
    add(await crateAt(reader, nearest));
  } else {
    const doc = (await reader.parseToml(file)) as Toml;
    const ws = doc.workspace as Toml;
    const exclude = strings(ws.exclude).map((e) => posix.normalize(join(rootDir, e)));
    add(await crateAt(reader, rootDir));
    for (const pattern of strings(ws.members)) {
      const glob = posix.normalize(join(rootDir, pattern)).replace(/\/$/, '');
      const re = globToRegExp(`${glob}/Cargo.toml`);
      const hits = reader.files.files.filter((f) => re.test(f)).map((f) => docDir(f));
      if (hits.length === 0 && !/[*?[]/.test(pattern))
        open ??= `member \`${pattern}\` has no manifest`;
      for (const d of hits) if (!exclude.includes(d)) add(await crateAt(reader, d));
    }
  }
  const lock = await reader.parseToml(join(rootDir ?? nearest, 'Cargo.lock'));
  const lockNames = new Set(
    (lock && Array.isArray(lock.package) ? lock.package : []).flatMap((p) =>
      isRecord(p) && typeof p.name === 'string' ? [p.name] : [],
    ),
  );
  const self = crates.find((c) => c.dir === nearest);
  return { file, crates, lockNames, ...(self && { self }), ...(open && { open }) };
}

/* ---------- deno, uv, poetry ---------- */

async function denoTasks(
  reader: Reader,
  from: string,
): Promise<{ near: Defined; members: Defined[] } | undefined> {
  for (const d of upwards(from)) {
    for (const name of ['deno.json', 'deno.jsonc']) {
      const file = join(d, name);
      const doc = await reader.parseJsonc(file);
      if (doc === undefined) continue;
      if (doc === null)
        return {
          near: { file, names: new Set(), open: `\`${file}\` does not parse` },
          members: [],
        };
      const names = new Set(isRecord(doc.tasks) ? Object.keys(doc.tasks) : []);
      // A package.json next to the config: `deno task` runs its scripts too.
      const pkg = await reader.parseJsonc(join(d, 'package.json'));
      if (pkg && isRecord(pkg.scripts)) for (const s of Object.keys(pkg.scripts)) names.add(s);
      // A workspace member inherits the root's tasks.
      for (const up of upwards(d).slice(1)) {
        for (const rootName of ['deno.json', 'deno.jsonc']) {
          const root = await reader.parseJsonc(join(up, rootName));
          if (root && root.workspace !== undefined && isRecord(root.tasks)) {
            for (const t of Object.keys(root.tasks)) names.add(t);
          }
        }
      }
      const members: Defined[] = [];
      for (const m of Array.isArray(doc.workspace) ? strings(doc.workspace) : []) {
        for (const n of ['deno.json', 'deno.jsonc']) {
          const mf = posix.normalize(join(d, join(m, n)));
          const md = await reader.parseJsonc(mf);
          if (md && isRecord(md.tasks))
            members.push({ file: mf, names: new Set(Object.keys(md.tasks)) });
        }
      }
      return { near: { file, names }, members };
    }
  }
  return undefined;
}

async function pythonScripts(reader: Reader, from: string): Promise<Defined | undefined> {
  for (const d of upwards(from)) {
    const file = join(d, 'pyproject.toml');
    const doc = await reader.parseToml(file);
    if (doc === undefined) continue;
    if (doc === null) return { file, names: new Set(), open: 'does not parse' };
    const names = new Set<string>();
    const project = isRecord(doc.project) ? doc.project : {};
    const poetry = isRecord(doc.tool) && isRecord(doc.tool.poetry) ? doc.tool.poetry : {};
    for (const t of [project.scripts, project['gui-scripts'], poetry.scripts]) {
      if (isRecord(t)) for (const k of Object.keys(t)) names.add(k);
    }
    return { file, names };
  }
  return undefined;
}

/* ---------- regolith ---------- */

interface RegolithProject {
  file: string;
  profiles: Set<string>;
  filters: Set<string>;
}

/** A Regolith `config.json` (one with a `regolith` object); null when it does not parse. */
async function regolithAt(
  reader: Reader,
  dir: string,
): Promise<RegolithProject | null | undefined> {
  const file = join(dir, 'config.json');
  const doc = await reader.parseJsonc(file);
  if (doc === undefined || (doc !== null && !isRecord(doc.regolith))) return undefined;
  if (doc === null) return null;
  const r = doc.regolith as Toml;
  return {
    file,
    profiles: new Set(isRecord(r.profiles) ? Object.keys(r.profiles) : []),
    filters: new Set(isRecord(r.filterDefinitions) ? Object.keys(r.filterDefinitions) : []),
  };
}

/**
 * `regolith run <profile>` and `apply-filter <filter>` against the project's `config.json`.
 * Regolith reads `config.json` from the working dir only: the nearest project above the doc, or
 * the only project of the repository.
 */
async function verifyRegolith(
  claim: Claim,
  ctx: CheckContext,
  reader: Reader,
): Promise<CheckResult> {
  const { dirs, explicit } = claimDir(claim);
  let project: RegolithProject | null | undefined;
  for (const d of explicit ? dirs : upwards(dirs[0] as string)) {
    project = await regolithAt(reader, d);
    if (project !== undefined) break;
  }
  if (project === undefined && !explicit) {
    const all = ctx.index.files.files.filter((f) => posix.basename(f) === 'config.json');
    const projects = (await Promise.all(all.map((f) => regolithAt(reader, docDir(f))))).filter(
      (p) => p !== undefined,
    );
    if (projects.length === 1) project = projects[0];
  }
  if (project === undefined) return unknown(claim, 'scripts', 'no Regolith config.json');
  if (project === null) return unknown(claim, 'scripts', '`config.json` does not parse');
  const filter = claim.meta?.target === 'filter';
  const names = filter ? project.filters : project.profiles;
  if (names.has(claim.value)) return pass(claim, 'scripts', [project.file]);
  const prose = claim.meta?.prose === 'true';
  // A name in prose ("the `eslint` filter") may mean something else: only a rename is a finding.
  const near = prose
    ? [...names].find((n) => isRename(claim.value, n))
    : closest(claim.value, [...names], 2);
  if (prose && near === undefined) {
    return unknown(claim, 'scripts', `no ${filter ? 'filter' : 'profile'} with this name`, [
      project.file,
    ]);
  }
  const where = filter ? 'the filter definitions' : 'the profiles';
  return fail(
    claim,
    'scripts',
    ctx.severity,
    `${filter ? 'Filter' : 'Profile'} \`${claim.value}\` is not defined in ${where} of \`${project.file}\`${near ? ` (did you mean \`${near}\`?)` : ''}`,
    [project.file],
    near,
  );
}

/* ---------- verification ---------- */

const NOUN: Record<string, string> = {
  make: 'Target',
  just: 'Recipe',
  mise: 'Task',
  deno: 'Task',
};

/** Dirs the claim runs in, nearest first: the `cd`/`-C` dir (doc- or root-relative), else the doc's. */
function claimDir(claim: Claim): { dirs: string[]; explicit: boolean } {
  const dir = claim.meta?.dir;
  if (dir === undefined) return { dirs: [docDir(claim.file)], explicit: false };
  const norm = (d: string) => {
    const n = posix.normalize(d).replace(/\/+$/, '');
    return n === '.' ? '' : n;
  };
  return { dirs: [norm(posix.join(docDir(claim.file), dir)), norm(dir)], explicit: true };
}

function missing(claim: Claim, ctx: CheckContext, def: Defined, others: Defined[]): CheckResult {
  const name = claim.value;
  if (def.names.has(name)) return pass(claim, 'scripts', [def.file]);
  if (def.open !== undefined)
    return unknown(claim, 'scripts', `\`${def.file}\` ${def.open}`, [def.file]);
  const elsewhere = others.find((o) => o.names.has(name));
  if (elsewhere !== undefined) {
    return unknown(claim, 'scripts', `defined in \`${elsewhere.file}\`; may be run from there`, [
      elsewhere.file,
    ]);
  }
  const near = closest(name, [...def.names], 2);
  const noun = NOUN[claim.meta?.pm ?? ''] ?? 'Name';
  return fail(
    claim,
    'scripts',
    ctx.severity,
    `${noun} \`${name}\` is not defined in \`${def.file}\`${near ? ` (did you mean \`${near}\`?)` : ''}`,
    [def.file],
    near,
  );
}

/** Every file named like `test` across the repo, for "defined elsewhere". */
function allOf(files: FileIndex, test: (f: string) => boolean): string[] {
  return files.files.filter(test);
}

async function verifyMake(claim: Claim, ctx: CheckContext, reader: Reader): Promise<CheckResult> {
  const { dirs, explicit } = claimDir(claim);
  // make reads only the current dir; a doc usually means the nearest Makefile above it.
  const candidates = explicit ? dirs : upwards(dirs[0] as string);
  let file: string | undefined;
  let dir = '';
  for (const d of candidates) {
    file = MAKEFILES.map((m) => join(d, m)).find((f) => ctx.index.files.hasFile(f));
    if (file !== undefined) {
      dir = d;
      break;
    }
  }
  if (file === undefined) return unknown(claim, 'scripts', 'no Makefile');
  const parseMake = (f: string) =>
    reader.memo(`make:${f}`, async () => makeTargets((await reader.text(f)) ?? '', f));
  const def = await parseMake(file);
  if (!def.names.has(claim.value) && def.open === undefined) {
    // GNU make builds `x` from `x.c` and `x.o` from `x.c` by built-in rules, and a file `x` is
    // simply up to date.
    const prefix = join(dir, claim.value);
    const stem = prefix.replace(/\.[^./]+$/, '');
    if (
      ctx.index.files.files.some(
        (f) => f === prefix || f.startsWith(`${prefix}.`) || f.startsWith(`${stem}.`),
      ) ||
      ctx.index.files.hasDir(prefix)
    ) {
      return unknown(claim, 'scripts', 'names a file make may build by an implicit rule', [file]);
    }
  }
  const others = await Promise.all(
    allOf(ctx.index.files, (f) => f !== file && MAKEFILES.includes(posix.basename(f))).map(
      parseMake,
    ),
  );
  return missing(claim, ctx, def, others);
}

async function verifyJust(claim: Claim, ctx: CheckContext, reader: Reader): Promise<CheckResult> {
  const { dirs } = claimDir(claim);
  for (const d of upwards(dirs[0] as string)) {
    const file = ctx.index.files.files.find(
      (f) => docDir(f) === d && JUSTFILE.test(posix.basename(f)),
    );
    if (file === undefined) continue;
    const parseJust = (f: string) =>
      reader.memo(`just:${f}`, async () => justRecipes((await reader.text(f)) ?? '', f));
    const def = await parseJust(file);
    const others = await Promise.all(
      allOf(ctx.index.files, (f) => f !== file && JUSTFILE.test(posix.basename(f))).map(parseJust),
    );
    return missing(claim, ctx, def, others);
  }
  return unknown(claim, 'scripts', 'no justfile');
}

async function verifyMise(claim: Claim, ctx: CheckContext, reader: Reader): Promise<CheckResult> {
  const { dirs } = claimDir(claim);
  // mise merges the configs of the current dir and every parent.
  const chain: Defined[] = [];
  for (const d of upwards(dirs[0] as string)) {
    const def = await miseTasks(reader, d);
    if (def !== undefined) chain.push(def);
  }
  const [first] = chain;
  if (first === undefined) return unknown(claim, 'scripts', 'no mise config');
  const bad = chain.find((d) => d.open !== undefined);
  const merged: Defined = {
    file: bad?.file ?? first.file,
    names: new Set(chain.flatMap((d) => [...d.names])),
    ...(bad?.open !== undefined && { open: bad.open }),
  };
  const configDirs = new Set(
    ctx.index.files.files
      .filter((f) => MISE_FILES.some((m) => f === m || f.endsWith(`/${m}`)))
      .map((f) => {
        const m = MISE_FILES.find((x) => f === x || f.endsWith(`/${x}`)) as string;
        return f === m ? '' : f.slice(0, -m.length - 1);
      }),
  );
  const others: Defined[] = [];
  for (const d of configDirs) {
    if (upwards(dirs[0] as string).includes(d)) continue;
    const def = await miseTasks(reader, d);
    if (def !== undefined) others.push(def);
  }
  return missing(claim, ctx, merged, others);
}

async function verifyDeno(claim: Claim, ctx: CheckContext, reader: Reader): Promise<CheckResult> {
  const found = await denoTasks(reader, claimDir(claim).dirs[0] as string);
  if (found === undefined) return unknown(claim, 'scripts', 'no deno.json');
  return missing(claim, ctx, found.near, found.members);
}

async function verifyPython(claim: Claim, reader: Reader): Promise<CheckResult> {
  const def = await pythonScripts(reader, claimDir(claim).dirs[0] as string);
  if (def?.names.has(claim.value)) return pass(claim, 'scripts', [def.file]);
  // `uv run pytest` runs a dependency's command, `uv run ruff` anything on PATH.
  return unknown(claim, 'scripts', 'may be a dependency or a command on PATH');
}

const CARGO_NOUN: Record<string, string> = {
  package: 'Package',
  bin: 'Binary',
  example: 'Example',
  feature: 'Feature',
};

async function verifyCargo(claim: Claim, ctx: CheckContext, reader: Reader): Promise<CheckResult> {
  const target = claim.meta?.target ?? '';
  const ws = await cargoWorkspace(reader, claimDir(claim).dirs[0] as string);
  if (ws === undefined) return unknown(claim, 'scripts', 'no Cargo.toml');
  if (ws.open !== undefined)
    return unknown(claim, 'scripts', `\`${ws.file}\`: ${ws.open}`, [ws.file]);
  const name = claim.value;
  const noun = CARGO_NOUN[target] ?? 'Name';
  const files = (cs: Crate[]) => cs.map((c) => join(c.dir, 'Cargo.toml'));
  const report = (pool: string[], where: string, scope: Crate[]): CheckResult => {
    const near = closest(name, pool, 2);
    return fail(
      claim,
      'scripts',
      ctx.severity,
      `${noun} \`${name}\` is not defined in ${where}${near ? ` (did you mean \`${near}\`?)` : ''}`,
      files(scope),
      near,
    );
  };
  if (target === 'package') {
    const hit = ws.crates.find((c) => c.name === name);
    if (hit) return pass(claim, 'scripts', files([hit]));
    // `cargo build -p serde` builds a dependency: not a member, still valid.
    if (ws.lockNames.has(name) || ws.crates.some((c) => c.deps.has(name))) {
      return unknown(claim, 'scripts', 'a dependency, not a workspace member', [ws.file]);
    }
    // Without a lockfile a transitive dependency is invisible: only a near member name is sure.
    if (
      ws.lockNames.size === 0 &&
      closest(
        name,
        ws.crates.map((c) => c.name),
        2,
      ) === undefined
    ) {
      return unknown(claim, 'scripts', 'no Cargo.lock; may be a transitive dependency', [ws.file]);
    }
    return report(
      ws.crates.map((c) => c.name),
      `the Cargo workspace (\`${ws.file}\`)`,
      ws.crates,
    );
  }
  const pkgName = claim.meta?.package;
  let scope: Crate[];
  if (pkgName !== undefined) {
    const hit = ws.crates.find((c) => c.name === pkgName);
    if (hit === undefined) return unknown(claim, 'scripts', `package \`${pkgName}\` not found`);
    scope = [hit];
  } else if (target === 'feature') {
    // Features apply to the current package; in a virtual workspace that depends on the members.
    if (ws.self === undefined) return unknown(claim, 'scripts', 'no single package selected');
    scope = [ws.self];
  } else scope = ws.crates;
  if (scope.some((c) => c.open !== undefined)) {
    return unknown(claim, 'scripts', 'a package declares unnamed targets', files(scope));
  }
  const key = target === 'bin' ? 'bins' : target === 'example' ? 'examples' : 'features';
  const owner = scope.find((c) => c[key].has(name));
  if (owner) return pass(claim, 'scripts', files([owner]));
  const pool = scope.flatMap((c) => [...c[key]]);
  const where =
    scope.length === 1
      ? `package \`${(scope[0] as Crate).name}\``
      : `the Cargo workspace (\`${ws.file}\`)`;
  return report(pool, where, scope);
}

/** Verifies `script` claims of the tools in `TOOL_PMS`. */
export async function verifyTools(
  claims: readonly Claim[],
  ctx: CheckContext,
): Promise<CheckResult[]> {
  const reader = new Reader(ctx.index.root, ctx.index.files);
  const out: CheckResult[] = [];
  for (const claim of claims) {
    switch (claim.meta?.pm) {
      case 'make':
        out.push(await verifyMake(claim, ctx, reader));
        break;
      case 'just':
        out.push(await verifyJust(claim, ctx, reader));
        break;
      case 'mise':
        out.push(await verifyMise(claim, ctx, reader));
        break;
      case 'deno':
        out.push(await verifyDeno(claim, ctx, reader));
        break;
      case 'cargo':
        out.push(await verifyCargo(claim, ctx, reader));
        break;
      case 'regolith':
        out.push(await verifyRegolith(claim, ctx, reader));
        break;
      default:
        out.push(await verifyPython(claim, reader));
    }
  }
  return out;
}
