# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Built-in prices for OpenAI `gpt-6-luna`, `gpt-6.1-terra` and `gpt-6.2-sol` (standard rates up to 272K input tokens), so `--llm` and the evals can bound their cost.
- Skills are in the default targets: any `SKILL.md` under `.claude/skills/`, `.agents/skills/` or `.codex/skills/`, at any depth. A skill often describes another project, so its missing paths fail only under a specific dir of the repository (at least two levels deep) or a dir of the skill named by a link, and scripts, `pnpm exec` binaries, symbols and versions it names but the repository lacks are `unknown`, unless the command names a workspace package.
- `check --hook` for Claude Code and Codex hooks: reads the hook payload on stdin, checks the edited doc (`PostToolUse`, including Codex `apply_patch`) or the docs changed since `HEAD` (`Stop`), and exits 2 with the `agent` report on stderr on findings, 0 otherwise, 1 when the hook itself fails. [docs/agents.md](docs/agents.md) has the settings, a git hook for other agents and a skill.

### Changed

- Paths: a link to a page named after a file (`root.tsx` for `root.tsx.md`), an extensionless module specifier (`lib/telemetry/track` for `track.ts`) and a path through a tracked symlink (resolving inside the repository) or a submodule pass, a path inside a submodule is `unknown`, a missing path that exists below another dir, sits right after a link to another site, is named as another repository, illustrates a list introduced as an example, is planned ("(future)", "may use"), is overwritten by a run or is a `YourService` placeholder is `unknown`. Found by rerunning the 26-repository study on fresh clones, which now reports 43 findings, all true positives (it said 10 before; on fresh clones the commit that published it reports 80, 40 of them false).
- Paths the prose says were removed ("`x/` has been removed", "the deleted ... `x`"), hedges as optional ("if it exists", "when present") or that are placeholders (`ComponentName/`, `plugin-name.md`) are `unknown`, and a `.js` path on a line about imports passes when its `.ts` source exists.
- `pnpm view`, `info` and `show` are not scripts, and a binary is found in a package scoped under its own name (`dotenvx` in `@dotenvx/dotenvx`).
- Snippets: a re-export the importing package cannot resolve in its own module mode (an extensionless `export * from './constants'` in an ESM package under NodeNext) is `unknown` instead of failing as a missing export.
- Plans, specs, analyses, research notes, dated notes and `archive/` dirs are skipped by the default targets, like decision records: `plans/`, `specs/`, `analysis/`, `research/`, `proposals/` and `rfcs/` dirs, and `*-plan.md`, `ROADMAP.md` or `2026-06-24-*.md` files.
- Paths the prose right before them puts in the past ("moved from", "formerly", "phase 10 said") are `unknown`.
- Snippets: a missing export of a module that re-exports a package wholesale (`export * from '@prisma/client'`) is `unknown`.
- Symbols: models, types and enums of Prisma schemas are indexed, so `Job.durationMs` resolves against `schema.prisma`.

### Added

- `check --fast` skips the checks that load the TypeScript compiler (`symbols`, `snippets`), and `check --checks <ids>` runs only the named checks.
- A reproducible benchmark of wall time and peak memory, overall and per check (`bench/perf`).
- `scripts` checks more than npm: `mise run` tasks (TOML tasks, aliases and file tasks, merged from parent dirs), `make` targets, `just` recipes and aliases, `deno task` tasks (deno.json(c), workspace members and package.json scripts), `cargo` packages, binaries, examples and features of the workspace, and `uv run`/`poetry run` project scripts. Configs that may define names ctxtruth cannot see (includes, pattern rules, imports) make a missing name `unknown`.
- Regolith projects: `regolith run|watch <profile>` and `regolith apply-filter <filter>` are checked against `config.json`; lowercase names in prose before "filter" or "profile" fail only as renames.
- Relative package paths of `go run|build|test` and files run by `uv run`, `deno run` or `cargo install --path` are path claims.

### Fixed

- A target doc that cannot be read (a dangling symlink, as vercel/ai's README at the study commit) is skipped instead of failing the run with exit code 2.
- A snippet that pulls more than 5,000 repository files into its TypeScript Program is `unknown` instead of running out of memory; the other snippets of its group are retried one by one.
- A workspace package name that the repository also declares as an ambient module (`declare module 'orca'`, a plugin API) is no longer mapped to the package's sources, so its snippets are `unknown`.

### Changed

- Faster `symbols` on large codebases (rename candidates bucketed by length), globs compiled once, no TypeScript compiler load in repositories without JS or TS sources, and Node's compile cache enabled for the CLI.

## [0.1.0]

First public release.

### Changed

- Documentation sites (VitePress, VuePress, Docusaurus, MkDocs, mdBook, Jekyll, Astro Starlight, Nuxt Content, Mintlify, TanStack-style and site packages) and historical records (ADRs, release notes, changelogs, blogs) are skipped by the default targets and listed in `report.skipped`; agent files inside them are still checked, and explicit `targets` check everything.
- Precision rules from a study on 26 real repositories: extensionless site links resolve to `.md` pages or are `unknown`; file extensions, bare names, unanchored paths and paths described as generated are not reported; type parameters, bare camelCase names, constants and placeholders are not symbols, and renames must be confident; output lines in shell blocks are not commands, and a missing bare binary may be a global tool; scripts are followed through `cd`, and scripts defined only in the root or in a subpackage are `unknown` when named from another package; snippets shown as counterexamples, importing the workspace, or failing on declarations outside the repository are `unknown`; versions stated as bounds are `unknown`.

### Added

- Markdown parser that extracts path, script and command claims from inline code, links, shell fences and (opt-in) prose, with `ctxtruth-ignore` and `ctxtruth-disable`/`ctxtruth-enable` markers.
- Repository index built from git (or a directory walk) with workspace-aware `package.json` discovery.
- `paths` check with did-you-mean and moved-file suggestions; gitignored and weak paths are reported as `unknown`.
- `scripts` check for npm, pnpm, yarn and bun invocations, including workspace filters.
- `commands` check for binaries used in shell fences.
- `symbols` check: functions, classes and members named in inline code are looked up in a syntactic index of the TypeScript and JavaScript sources, with rename suggestions; globals, package imports and framework APIs are `unknown`.
- `snippets` check: `ts`/`tsx` fences are type-checked against the repository (nearest `tsconfig.json`, workspace packages mapped to their sources) and fail only on drift-type diagnostics.
- `versions` check: `pkg@range` mentions and install arguments are compared with `node_modules`, the lockfile (npm, pnpm, yarn) or the declared range.
- `agent` output format for coding agents that run the CLI: one actionable line per stale claim with an explicit replacement; selected automatically when a coding agent is detected (`CLAUDECODE`, `GEMINI_CLI`) or via `CTXTRUTH_FORMAT`.
- `markdown` (pull request comment) and `sarif` (code scanning) output formats, plus `--output`, `--sarif` and `--link-base`.
- `--new-only --base <ref>`: compares with the merge base in a temporary git worktree and reports only the claims a change made false, telling code changes apart from doc edits.
- `--changed-only --base <ref>`: only checks docs, and claims about code, changed since the base.
- `ctxtruth blame`: finds the commit that made each stale claim false (shared binary search over the first-parent history in one temporary worktree), or reports it as stale when written, broken by uncommitted changes, or undetermined; names files the breaking commit renamed or deleted.
- `ctxtruth history`: walks the history and records stale episodes (opened by code or docs, resolved by code or docs, days and commits open) as text, JSON or JSONL.
- DriftBench: a dataset builder over pinned open-source repositories, with a dataset card.
- Composite GitHub Action that upserts a single pull request comment and uploads SARIF.
- Configuration via `ctxtruth.config.json`/`.ts`/`.js`, validated, with a `defineConfig` helper.
- Text and JSON reports with per-file freshness scores.
- `ctxtruth check` CLI with `--format`, `--config`, `--root`, `--fail-on`, `--verbose` and `--no-color`, and exit codes 0/1/2.
- Programmatic API: `check`, `defineConfig`, `formatReport` and the report types.
- Plugin API for custom checks (`ctxtruth/plugin`), loaded from config `plugins`, and `ignoreRegions`: see `docs/plugins.md`.
- `--untrusted`: never imports config or plugin code from the repository, also on `blame` and `history`. The GitHub Action enables it by default on `pull_request_target`.
- Opt-in semantic drift check (`--llm`, `--llm-scope`, `--fix`): a model judges sections about changed code within a budget, with cost tracking, Anthropic and OpenAI providers, keys from the environment only, and proposed fixes that are never written to the docs.
- Versioned JSON Schemas for the report, `blame` and `history` output (`ctxtruth/schema/*.json`).
- Evals that measure the semantic check.
- npm publishing with provenance (`release` workflow) and GitHub Marketplace metadata for the Action.
