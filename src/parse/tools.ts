import { inlinePath } from './paths.js';
import { blocked, PLACEHOLDER, scan, type Extracted, type Scan, type Tok } from './shell.js';

/**
 * Claims of build tools and task runners outside npm: mise, make, just, cargo, go, uv, poetry,
 * deno and Regolith (Minecraft Bedrock add-ons). Names become `script` claims with `meta.pm` naming the tool (checked by `scripts`);
 * relative package and file arguments become `path` claims. Returns undefined for a binary that
 * is not one of these tools, and [] when the line names nothing checkable.
 */
export function toolClaims(name: string, args: Tok[]): Extracted[] | undefined {
  switch (name) {
    case 'mise':
      return mise(args);
    case 'make':
      return make(args);
    case 'just':
      return just(args);
    case 'cargo':
      return cargo(args);
    case 'go':
      return go(args);
    case 'uv':
    case 'poetry':
      return pythonRun(name, args);
    case 'deno':
      return deno(args);
    case 'regolith':
      return regolith(args);
  }
  return undefined;
}

/** Ignored flags that take no value; anything else unknown blocks the positionals after it. */
const flags = (list: string): Record<string, string> =>
  Object.fromEntries(list.split(' ').map((f) => [f, 'ignored']));

function named(
  pm: string,
  sc: Scan,
  tok: Tok | undefined,
  meta: Record<string, string> = {},
  value = tok?.text,
): Extracted[] {
  if (!tok || !value || PLACEHOLDER.test(value) || blocked(sc, tok)) return [];
  return [{ kind: 'script', value, index: tok.at, meta: { pm, ...meta } }];
}

/** A relative package or file argument (`./cmd/api`, `scripts/seed.py`) as a path claim. */
function pathArg(tok: Tok, sc: Scan, strip?: RegExp): Extracted[] {
  if (blocked(sc, tok)) return [];
  const text = strip ? tok.text.replace(strip, '') : tok.text;
  if (text === '' || text === '.' || text === './') return [];
  const parts = text.startsWith('/') ? null : inlinePath(text);
  return parts ? [{ kind: 'path', ...parts, index: tok.at }] : [];
}

const dirMeta = (sc: Scan): Record<string, string> =>
  sc.meta.dir === undefined ? {} : { dir: sc.meta.dir };

/** `mise run build`, `mise r build`, `mise tasks run build` (the `mise build` shorthand is left out). */
function mise(args: Tok[]): Extracted[] {
  const sc = scan(
    args,
    { '-C': 'dir', '--cd': 'dir', '-E': 'env', '--env': 'env', '-j': 'jobs', '--jobs': 'jobs' },
    flags('-q --quiet -v --verbose -y --yes -f --force -n --dry-run --raw --timings'),
  );
  const [sub, a, b] = sc.pos;
  let task: Tok | undefined;
  if (sub?.text === 'run' || sub?.text === 'r') task = a;
  else if (sub?.text === 'tasks' && a?.text === 'run') task = b;
  // `//pkg:task` (monorepo) and `lint:*` (patterns) name tasks we cannot resolve.
  if (task === undefined || /\/\/|[*?]/.test(task.text)) return [];
  return named('mise', sc, task, dirMeta(sc));
}

/** `make build`, `make -C app test`; variable assignments (`make build DEBUG=1`) are skipped. */
function make(all: Tok[]): Extracted[] {
  const args = all.filter((t) => !/^-j\d+$/.test(t.text));
  const sc = scan(
    args,
    { '-C': 'dir', '--directory': 'dir', '-f': 'file', '--file': 'file', '-j': 'jobs' },
    flags(
      '-s --silent -k --keep-going -B --always-make -n --dry-run -i -e -w --no-print-directory',
    ),
  );
  // `-j` without a count is common and would swallow the target.
  if (args.some((t) => t.text === '-j' || t.text === '--jobs')) return [];
  if (sc.meta.file !== undefined) return [];
  const [target] = sc.pos.filter((t) => !t.text.includes('='));
  return named('make', sc, target, dirMeta(sc));
}

/** `just test`; `just mod::recipe` and recipes with a path are left out. */
function just(args: Tok[]): Extracted[] {
  const sc = scan(
    args,
    { '-d': 'dir', '--working-directory': 'dir', '-f': 'file', '--justfile': 'file' },
    flags('-q --quiet -v --verbose -n --dry-run --yes'),
  );
  if (sc.meta.file !== undefined || sc.meta.dir !== undefined) return [];
  const [recipe] = sc.pos;
  if (recipe === undefined || /::|\/|=/.test(recipe.text)) return [];
  return named('just', sc, recipe);
}

const CARGO_TARGETED = new Set([
  'run',
  'build',
  'b',
  'test',
  't',
  'check',
  'c',
  'bench',
  'clippy',
  'doc',
  'd',
  'r',
]);

/**
 * `cargo run -p api --bin server --features metrics`: the package, binary, example and feature
 * names, each a `script` claim with `meta.target`. `cargo install --path x` gives a path claim.
 */
function cargo(args: Tok[]): Extracted[] {
  const sub = args.find((t) => !t.text.startsWith('-') && !t.text.startsWith('+'));
  if (sub === undefined) return [];
  const rest = args.slice(args.indexOf(sub) + 1);
  if (sub.text === 'install') {
    const sc = scan(rest, { '--path': 'path' });
    const at = rest.findIndex((t) => t.text === '--path');
    const tok = at >= 0 ? rest[at + 1] : undefined;
    return sc.meta.path !== undefined && tok !== undefined
      ? pathArg(tok, { ...sc, unknown: [] })
      : [];
  }
  if (!CARGO_TARGETED.has(sub.text)) return [];
  const out: Extracted[] = [];
  const toks = new Map<string, Tok[]>();
  let blockedAll = false;
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i] as Tok;
    if (t.text === '--') break;
    const eq = t.text.indexOf('=');
    const flag = eq > 0 ? t.text.slice(0, eq) : t.text;
    const key = {
      '-p': 'package',
      '--package': 'package',
      '--bin': 'bin',
      '--example': 'example',
      '-F': 'feature',
      '--features': 'feature',
    }[flag];
    if (key === undefined) {
      // A value-taking flag we do not know (`--target x86_64`) makes the rest unreliable.
      if (t.text.startsWith('-') && eq < 0 && !CARGO_BOOLEAN.has(flag)) blockedAll = true;
      continue;
    }
    if (eq > 0) {
      const at = t.at + eq + 1;
      toks.set(key, [
        ...(toks.get(key) ?? []),
        { text: t.text.slice(eq + 1), at, end: t.end, op: false },
      ]);
    } else {
      const v = rest[++i];
      if (v !== undefined && !v.text.startsWith('-')) toks.set(key, [...(toks.get(key) ?? []), v]);
    }
  }
  if (blockedAll) return [];
  // `--workspace --features x` enables x in every selected member, not one package.
  if (rest.some((t) => t.text === '--workspace' || t.text === '--all')) toks.delete('feature');
  const packages = toks.get('package') ?? [];
  const pkg = packages.length === 1 ? packages[0]?.text : undefined;
  const none: Scan = { pos: [], meta: {}, unknown: [] };
  for (const [key, list] of toks) {
    for (const tok of list) {
      if (key === 'feature') {
        // `-F a,b` and `--features "a b"` list several features.
        let off = 0;
        for (const part of tok.text.split(/[,\s]+/)) {
          const at = tok.text.indexOf(part, off);
          off = at + part.length;
          if (part === '' || part.includes('/')) continue;
          const sub = { ...tok, text: part, at: tok.at + at };
          const meta: Record<string, string> = { target: 'feature' };
          if (pkg !== undefined) meta.package = pkg;
          out.push(...named('cargo', none, sub, meta));
        }
      } else {
        // `-p serde@1.0`, `-p 'foo:*'`: package specs, not names.
        if (/[@:*/]/.test(tok.text)) continue;
        const meta: Record<string, string> = { target: key };
        if (key !== 'package' && pkg !== undefined) meta.package = pkg;
        out.push(...named('cargo', none, tok, meta));
      }
    }
  }
  return out;
}

const CARGO_BOOLEAN = new Set(
  (
    '--release -r --all-features --no-default-features --workspace --all --lib --bins --examples ' +
    '--tests --benches --all-targets --locked --frozen --offline -q --quiet -v -vv --verbose ' +
    '--no-run --no-fail-fast --doc --keep-going --ignore-rust-version --timings'
  ).split(' '),
);

const GO_TOOLS = new Set(['run', 'build', 'test', 'install', 'vet', 'generate', 'list']);

/** `go run ./cmd/api`, `go test ./internal/...`: relative package paths become path claims. */
function go(args: Tok[]): Extracted[] {
  const [sub, ...rest] = args;
  if (!sub || !GO_TOOLS.has(sub.text)) return [];
  const sc = scan(
    rest,
    {
      '-C': 'dir',
      '-o': 'out',
      '-tags': 'tags',
      '-run': 'run',
      '-count': 'count',
      '-timeout': 'timeout',
      '-ldflags': 'ldflags',
      '-gcflags': 'gcflags',
      '-p': 'p',
      '-mod': 'mod',
      '-bench': 'bench',
      '-coverprofile': 'coverprofile',
      '-covermode': 'covermode',
      '-exec': 'exec',
    },
    flags('-v -race -cover -x -n -a -short -failfast -json -trimpath -benchmem'),
  );
  if (sc.meta.dir !== undefined) return [];
  // `go run` takes one package; the words after it are the program's arguments.
  const pkgs = sub.text === 'run' ? sc.pos.slice(0, 1) : sc.pos;
  return pkgs
    .filter((t) => /^\.\.?\//.test(t.text) || (sub.text === 'run' && /\.go$/.test(t.text)))
    .flatMap((t) => pathArg(t, sc, /\/\.\.\.$/));
}

/**
 * `uv run serve`, `poetry run serve`: the name of a project script (it may also be a
 * dependency's command or anything on PATH, so a missing one is never a finding). A `.py` file
 * argument is a path claim.
 */
function pythonRun(tool: string, args: Tok[]): Extracted[] {
  const [sub, ...rest] = args;
  if (sub?.text !== 'run') return [];
  const sc = scan(
    rest,
    {
      '--with': 'with',
      '--package': 'package',
      '--python': 'python',
      '-p': 'python',
      '--extra': 'extra',
      '--group': 'group',
      '--directory': 'dir',
      '--project': 'project',
      '--env-file': 'env',
    },
    flags(
      '--frozen --locked --no-sync --isolated --all-extras --all-packages --no-dev -q --quiet -v --verbose',
    ),
  );
  const [first] = sc.pos;
  if (first === undefined || sc.meta.dir !== undefined || sc.meta.project !== undefined) return [];
  if (/\.py$/.test(first.text)) return pathArg(first, sc);
  if (first.text === 'python' || first.text.includes('/')) return [];
  return named(tool, sc, first);
}

/** `deno task dev` is a task claim; `deno run main.ts` a path claim. */
function deno(args: Tok[]): Extracted[] {
  const [sub, ...rest] = args;
  if (sub?.text === 'task') {
    const sc = scan(
      rest,
      {
        '--cwd': 'dir',
        '-c': 'config',
        '--config': 'config',
        '-f': 'filter',
        '--filter': 'filter',
      },
      flags('-r --recursive -q --quiet'),
    );
    if (sc.meta.config !== undefined || sc.meta.filter !== undefined || sc.meta.dir !== undefined)
      return [];
    if (rest.some((t) => t.text === '-r' || t.text === '--recursive')) return [];
    const [task] = sc.pos;
    if (task === undefined || /[*?]/.test(task.text)) return [];
    return named('deno', sc, task);
  }
  if (sub?.text === 'run') {
    // Permission flags (`--allow-net`, `--allow-read=x`, `-A`) never take a separate value.
    const perms = rest.filter(
      (t) => !/^(?:--(?:allow|deny)-[\w-]+(?:=.*)?|-[ARWNESI])$/.test(t.text),
    );
    const sc = scan(
      perms,
      { '-c': 'config', '--config': 'config', '--env-file': 'env' },
      flags('--allow-all -q --quiet --watch --unstable'),
    );
    const [file] = sc.pos;
    return file === undefined ? [] : pathArg(file, sc);
  }
  return [];
}

/** `regolith run build`, `regolith watch dev`: profiles; `regolith apply-filter fmt`: a filter. */
function regolith(args: Tok[]): Extracted[] {
  const sc = scan(args, {}, flags('--debug -d --force -f'));
  const [sub, name] = sc.pos;
  if (sub?.text === 'run' || sub?.text === 'watch') {
    return named('regolith', sc, name, { target: 'profile' });
  }
  if (sub?.text === 'apply-filter') return named('regolith', sc, name, { target: 'filter' });
  return [];
}
