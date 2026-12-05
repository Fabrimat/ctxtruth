import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { posix } from 'node:path';
import { closest, isRename } from '../util/distance.js';
import type { Check, CheckContext, CheckResult, Claim } from '../types.js';
import { docDir, fail, isSkill, OTHER_PROJECT, pass, unknown } from './result.js';
import { clean } from '../git/diff.js';
import { siteOf } from '../index/sites.js';

/** The dir a site link's leading `/` points at: the doc's site, else its top-level `docs/`. */
function siteRoot(file: string, ctx: CheckContext): string | undefined {
  return siteOf(file, ctx.index.sites)?.dir ?? (file.startsWith('docs/') ? 'docs' : undefined);
}

/** Candidate repo-relative resolutions in priority order; empty when all escape the repo. */
function candidates(claim: Claim, site: string | undefined): string[] {
  const norm = (p: string) => posix.normalize(p).replace(/\/+$/, '');
  const fromRoot = norm(claim.value.replace(/^\/+/, ''));
  const out =
    claim.meta?.anchor === 'root'
      ? [fromRoot, ...(site === undefined ? [] : [norm(posix.join(site, fromRoot))])]
      : [norm(posix.join(docDir(claim.file), claim.value)), fromRoot];
  return [...new Set(out)]
    .filter((p) => p !== '..' && !p.startsWith('../'))
    .map((p) => (p === '.' ? '' : p));
}

/** Paths git ignores, via one `check-ignore` call. Empty when git is unavailable. */
function gitIgnored(root: string, paths: string[]): Promise<Set<string>> {
  if (paths.length === 0) return Promise.resolve(new Set());
  return new Promise((resolve) => {
    const child = spawn('git', ['-C', root, 'check-ignore', '-z', '--stdin'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: clean(process.env),
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.on('error', () => resolve(new Set()));
    child.stdin.on('error', () => undefined);
    child.on('close', () =>
      resolve(
        new Set(
          out
            .split('\0')
            .filter(Boolean)
            .map((p) => p.replace(/\/$/, '')),
        ),
      ),
    );
    // Both forms so directory-only patterns (`dist/`) match paths that do not exist on disk.
    child.stdin.end(paths.flatMap((p) => [p, `${p}/`]).join('\0'));
  });
}

/** Tracked symlinks (mode 120000) and submodules (160000), via one `ls-files -s` call. */
function gitLinks(root: string): Promise<{ symlinks: string[]; submodules: string[] }> {
  return new Promise((resolve) => {
    const none = { symlinks: [], submodules: [] };
    const child = spawn('git', ['-C', root, 'ls-files', '-s', '-z'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      env: clean(process.env),
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.on('error', () => resolve(none));
    child.on('close', () => {
      const symlinks: string[] = [];
      const submodules: string[] = [];
      for (const entry of out.split('\0')) {
        const m = /^(120000|160000) \S+ \d+\t(.+)$/.exec(entry);
        if (m?.[2] !== undefined) (m[1] === '120000' ? symlinks : submodules).push(m[2]);
      }
      resolve({ symlinks, submodules });
    });
  });
}

/**
 * A missing path reached through a tracked symlink (`.agents/skills -> ../skills`) that resolves
 * inside the repository, or a submodule itself: pass. A path inside a submodule: unknown.
 */
function throughLink(
  cands: string[],
  root: string,
  links: { symlinks: string[]; submodules: string[] },
): 'pass' | 'submodule' | undefined {
  const under = (p: string, l: string) => p === l || p.startsWith(`${l}/`);
  if (cands.some((p) => links.submodules.includes(p))) return 'pass';
  if (cands.some((p) => links.submodules.some((l) => under(p, l)))) return 'submodule';
  let top: string;
  try {
    top = realpathSync(root);
  } catch {
    return undefined;
  }
  const inside = (p: string) => {
    if (!links.symlinks.some((l) => under(p, l)) || !existsSync(posix.join(root, p))) return false;
    try {
      const real = realpathSync(posix.join(root, p));
      return real === top || real.startsWith(`${top}/`) || real.startsWith(`${top}\\`);
    } catch {
      return false;
    }
  };
  return cands.some((p) => p !== '' && inside(p)) ? 'pass' : undefined;
}

/**
 * Whether the first directory the claim names (after any `./` and `../`) exists next to the doc
 * or at the repo root. Weak claims (`react-dom/client`, `origin/main`) and paths in a guide for
 * the users' projects (`app/layout.tsx`) are not anchored.
 */
function anchoredInRepo(claim: Claim, ctx: CheckContext): boolean {
  const parts = posix.normalize(claim.value.replace(/^\/+/, '')).split('/');
  const ups = parts.filter((p) => p === '..').length;
  const [first] = parts.filter((p) => p !== '..' && p !== '.');
  if (first === undefined) return false;
  const bases = claim.meta?.anchor === 'root' ? [''] : [docDir(claim.file), ''];
  return bases.some((base) => {
    const start = posix.normalize(posix.join(base, ...Array<string>(ups).fill('..')));
    if (start === '..' || start.startsWith('../')) return false;
    return ctx.index.files.hasDir(posix.join(start === '.' ? '' : start, first));
  });
}

/**
 * The one file next to the doc or at the root whose name is a typo-sized rename of `name`
 * (`.oxlintrc.json` -> `.oxlintrc.jsonc`); never a suffix of it (`.server.tsx` -> `server.tsx`).
 */
function renamedFile(name: string, claim: Claim, ctx: CheckContext): string | undefined {
  const dirs = new Set([docDir(claim.file), '']);
  const near = ctx.index.files.files.filter((f) => {
    const base = posix.basename(f);
    if (!dirs.has(docDir(f)) || base.endsWith(name) || name.endsWith(base)) return false;
    return isRename(name, base);
  });
  return near.length === 1 ? near[0] : undefined;
}

function suggest(
  target: string,
  ctx: CheckContext,
): { hint: string; suggestion: string } | undefined {
  const { files } = ctx.index.files;
  const moved = ctx.index.files.findByBasename(posix.basename(target));
  const [only] = moved;
  if (moved.length === 1 && only !== undefined && only !== target) {
    return { hint: ` (moved to \`${only}\`?)`, suggestion: only };
  }
  const ext = posix.extname(target);
  // Renames that extend or shorten the name (`format.ts` -> `formatting.ts`) exceed the edit
  // distance threshold; accept them when exactly one sibling shares the stem as a prefix.
  const dir = posix.dirname(target);
  const stem = posix.basename(target, ext);
  const siblings = files.filter((f) => {
    if (posix.dirname(f) !== dir || posix.extname(f) !== ext) return false;
    const other = posix.basename(f, ext);
    return (
      stem.length >= 3 && other.length >= 3 && (other.startsWith(stem) || stem.startsWith(other))
    );
  });
  const [sibling] = siblings;
  if (siblings.length === 1 && sibling !== undefined) {
    return { hint: ` (did you mean \`${sibling}\`?)`, suggestion: sibling };
  }
  const near = closest(
    target,
    files.filter((f) => posix.extname(f) === ext),
    Math.max(2, Math.floor(target.length * 0.2)),
  );
  return near === undefined
    ? undefined
    : { hint: ` (did you mean \`${near}\`?)`, suggestion: near };
}

/** `ComponentName/`, `plugin-name.local.md`: a name to fill in, not a file. */
const PLACEHOLDER = /^[A-Z][A-Za-z]*Name(?:\.|$)|[-_]name(?:[-_.]|$)|^(?:Your|My)[A-Z]/;

const MODULE_EXT = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

/** The source file an extensionless module specifier names, or its `index` file. */
function moduleFile(cands: string[], ctx: CheckContext): string | undefined {
  return cands
    .filter((p) => p !== '' && posix.extname(p) === '')
    .flatMap((p) => [
      ...MODULE_EXT.map((e) => `${p}${e}`),
      ...MODULE_EXT.map((e) => `${p}/index${e}`),
    ])
    .find((p) => ctx.index.files.hasFile(p));
}

/** Whether `value` (without its leading `./` and `../`) ends an existing path of the repo. */
function isSuffix(value: string, ctx: CheckContext): boolean {
  const tail = `/${value.replace(/^(?:\.\.?\/)+/, '').replace(/\/+$/, '')}`;
  return ctx.index.files.files.some((f) => f.endsWith(tail) || f.includes(`${tail}/`));
}

/** The `.ts` source a `.js` import specifier names (`./helpers.js` -> `./helpers.ts`). */
function tsSource(cands: string[], ctx: CheckContext): string | undefined {
  const ext = /\.([cm]?)js(x?)$/;
  return cands
    .filter((p) => ext.test(p))
    .flatMap((p) => [p.replace(ext, '.$1ts$2'), p.replace(ext, '.$1tsx')])
    .find((p) => ctx.index.files.hasFile(p));
}

/**
 * Whether a missing path in a skill is about this repository. Skills are often written for
 * other projects (a generic skill, one copied from another repo, the project a skill scaffolds),
 * and `docs/`, `src/` or `.claude/` exist almost everywhere. It is when the path's parent is a
 * specific dir of the repo, at least two levels deep (`.github/workflows/`, `docs/upgrading/`),
 * or a dir of the skill itself named by a Markdown link (`[ref](references/api.md)`). Vague
 * names (`supabase/supabase`, a branch `docs/my-change`) and suffixes of an existing path
 * (`scripts/search/` for `apps/docs/scripts/search/`) are not.
 */
function inThisRepo(claim: Claim, cands: string[], ctx: CheckContext): boolean {
  if (claim.meta?.shape === 'weak') return false;
  const { files } = ctx.index;
  if (isSuffix(claim.value, ctx)) return false;
  const skill = docDir(claim.file);
  return cands.some((p) => {
    const parent = docDir(p);
    if (!files.hasDir(parent)) return false;
    if (p.startsWith(`${skill}/`)) return claim.source === 'link';
    return parent.split('/').length >= 2;
  });
}

export const pathsCheck: Check = {
  id: 'paths',
  kinds: ['path'],
  async run(claims, ctx) {
    const { files } = ctx.index;
    const results: (CheckResult | { claim: Claim; cands: string[] })[] = claims.map((claim) => {
      const link = claim.source === 'link';
      const site = link ? siteRoot(claim.file, ctx) : undefined;
      const cands = candidates(claim, site);
      if (cands.length === 0) return unknown(claim, 'paths', 'outside repository');
      const found = cands.find((p) =>
        claim.meta?.dir === 'true'
          ? files.hasDir(p)
          : p === '' || files.hasFile(p) || files.hasDir(p),
      );
      if (found !== undefined) return pass(claim, 'paths', [found]);
      // `import ... from './helpers.js'`: TypeScript's ESM specifiers name the `.ts` source.
      const source = claim.meta?.import === 'true' ? tsSource(cands, ctx) : undefined;
      if (source !== undefined) return pass(claim, 'paths', [source]);
      // Site links name pages without their extension: `/config/pool`, `../guide/reporters`
      // (`<p>/index.md` already passed as the directory `<p>`).
      // A page named after a file: `../framework-conventions/root.tsx` -> `root.tsx.md`.
      const route = link && posix.extname(claim.value) === '';
      const page = link
        ? cands.flatMap((p) => [`${p}.md`, `${p}.mdx`]).find((p) => files.hasFile(p))
        : undefined;
      if (page !== undefined) return pass(claim, 'paths', [page]);
      // A module specifier without its extension: `lib/telemetry/track` -> `track.ts`.
      const module = claim.meta?.dir === 'true' ? undefined : moduleFile(cands, ctx);
      if (module !== undefined) return pass(claim, 'paths', [module]);
      // In a site, `/x` is the site's URL root (public assets, generated pages), not the repo's.
      // Outside any docs site an extensionless link is a broken repo link, as it would be on GitHub.
      if (site !== undefined && (route || claim.meta?.anchor === 'root')) {
        return unknown(claim, 'paths', 'site route');
      }
      // A bare filename (`config.ts`) usually names a file by basename, wherever it lives.
      if (!claim.value.includes('/') && claim.meta?.dir !== 'true') {
        const same = files.findByBasename(claim.value);
        if (same.length > 0) return pass(claim, 'paths', same);
      }
      if (claim.meta?.shape === 'weak' && !anchoredInRepo(claim, ctx)) {
        return unknown(claim, 'paths', 'not a repository path');
      }
      return { claim, cands };
    });

    const missing = results.filter((r): r is { claim: Claim; cands: string[] } => 'cands' in r);
    const ignored = await gitIgnored(ctx.index.root, [...new Set(missing.flatMap((m) => m.cands))]);
    const links =
      missing.length > 0 ? await gitLinks(ctx.index.root) : { symlinks: [], submodules: [] };

    return results.map((r) => {
      if (!('cands' in r)) return r;
      const { claim, cands } = r;
      const [target = ''] = cands;
      if (cands.some((p) => ignored.has(p))) return unknown(claim, 'paths', 'gitignored', [target]);
      if (claim.meta?.past === 'true') {
        return unknown(claim, 'paths', 'described as a past location', [target]);
      }
      if (claim.meta?.generated === 'true') {
        return unknown(claim, 'paths', 'described as generated', [target]);
      }
      // A Markdown link resolves one way only: these readings are for inline code.
      const link = claim.source === 'link';
      if (claim.meta?.external === 'true' && !link) {
        return unknown(claim, 'paths', 'in another repository', [target]);
      }
      if (claim.meta?.example === 'true') {
        return unknown(claim, 'paths', 'an example', [target]);
      }
      if (claim.meta?.hedged === 'true') {
        return unknown(claim, 'paths', 'described as optional', [target]);
      }
      if (claim.value.split('/').some((g) => PLACEHOLDER.test(g))) {
        return unknown(claim, 'paths', 'placeholder name', [target]);
      }
      if (isSkill(claim.file) && !inThisRepo(claim, cands, ctx)) {
        return unknown(claim, 'paths', OTHER_PROJECT, [target]);
      }
      // Tracked symlinks and submodules are one entry each in git's file list.
      const linked = throughLink(cands, ctx.index.root, links);
      if (linked === 'pass') return pass(claim, 'paths', [target]);
      if (linked === 'submodule') return unknown(claim, 'paths', 'inside a submodule', [target]);
      // `src/__tests__/x.test.ts` of a package named nearby, `../architecture/index.md` of
      // another page: the path exists, relative to a dir the doc does not spell out.
      if (
        !link &&
        claim.meta?.anchor !== 'root' &&
        claim.value.includes('/') &&
        isSuffix(claim.value, ctx)
      ) {
        return unknown(claim, 'paths', 'may be relative to another dir', [target]);
      }
      // A bare name (`my_module.ts`, `src/`, `.server.tsx`) is the vaguest claim: a naming
      // convention, or a dir of every package. It fails only as a rename of one real file.
      if (!claim.value.replace(/^\.\//, '').includes('/')) {
        const to = claim.meta?.dir === 'true' ? undefined : renamedFile(claim.value, claim, ctx);
        if (to === undefined) return unknown(claim, 'paths', 'bare name', [target]);
        return fail(
          claim,
          'paths',
          ctx.severity,
          `Path \`${claim.value}\` does not exist (did you mean \`${to}\`?)`,
          [target],
          to,
        );
      }
      if (!anchoredInRepo(claim, ctx)) {
        return unknown(claim, 'paths', 'not anchored in the repository', [target]);
      }
      const s = claim.meta?.dir === 'true' ? undefined : suggest(target, ctx);
      return fail(
        claim,
        'paths',
        ctx.severity,
        `Path \`${claim.value}\` does not exist${s?.hint ?? ''}`,
        [target],
        s?.suggestion,
      );
    });
  },
};
