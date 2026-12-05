# Coding agents

Coding agents read `AGENTS.md`, `CLAUDE.md`, skills and `docs/` as ground truth, and they also write them.
The cheapest moment to catch a stale claim is right after an agent edits a doc, while it still has the context to fix it.

## Claude Code and Codex hooks

`ctxtruth check --hook` reads the hook payload the agent sends on stdin and checks only what it names:

- after an edit of a Markdown file (`PostToolUse`), that file: Claude Code's `Edit`, `MultiEdit` and `Write` name it in `tool_input.file_path`, Codex's `apply_patch` in the patch text;
- when the agent stops (`Stop`), the docs changed in the working tree since `HEAD`, untracked ones included.

It prints nothing and exits 0 when the docs are fine or there is nothing to check (an edit of a non-Markdown file, a repository without git).
On findings it prints the `agent` report on stderr and exits 2, which the agent receives: after an edit the agent sees the stale claims, and a stop is blocked until it fixes them.
A stop hook that already blocked once (`stop_hook_active`) lets the agent stop, so it never loops.
If the hook itself fails (bad input, a broken config), it exits 1, which is reported to the user without blocking the agent.

Check every doc a Claude Code agent edits, in `.claude/settings.json`:

<!-- ctxtruth-ignore -->

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Edit|MultiEdit|Write",
        "hooks": [{ "type": "command", "command": "npx ctxtruth check --hook --fast" }]
      }
    ]
  }
}
```

Or check all the docs changed in the session once, when the agent wants to stop:

<!-- ctxtruth-ignore -->

```json
{
  "hooks": {
    "Stop": [{ "hooks": [{ "type": "command", "command": "npx ctxtruth check --hook --fast" }] }]
  }
}
```

Both were tested with Claude Code in headless mode (`claude -p`): with the edit hook the agent received the finding right after its edit, and with the stop hook it replaced the stale path with the suggestion before stopping.

Codex (0.172 and later) reads the same `hooks.json` format, with `PostToolUse` and `Stop` events, and hands the stderr of an exit 2 to the model in the same way, so the same commands work there; the Codex side was checked against its source, not run end to end.

`--fast` skips the two checks that load the TypeScript compiler (`symbols` and `snippets`), which kept a run between 0.2 and 0.5 s and 90 and 150 MB on the mid-size repositories of [the benchmark](../bench/perf/README.md), and under 2 s on a 35,000-file monorepo. A hook that checks one doc is cheaper still: the index and the parser are most of the cost. On a machine short of memory, `NODE_OPTIONS=--max-semi-space-size=4` trims about 50 MB of V8's young generation at the same speed.
Drop it to type-check snippets too, or pick checks with `--checks paths,scripts`.
The other `check` options still apply, for example `--fail-on warning` or `--config`.
Use a pinned version or a local install rather than a floating `npx` download if the hook runs in many sessions.

## Other agents

For an agent without such hooks, tell it in `AGENTS.md` and back it with a git hook:

<!-- ctxtruth-ignore -->

```md
After editing any Markdown doc, run `npx ctxtruth check --fast --format agent <the docs you edited>` and fix what it reports.
```

A `pre-commit` hook that checks the staged docs:

<!-- ctxtruth-disable -->

```sh
#!/bin/sh
docs=$(git diff --cached --name-only --diff-filter=ACMR -- '*.md' '*.mdc')
[ -z "$docs" ] && exit 0
exec npx ctxtruth check --fast --format agent $docs
```

<!-- ctxtruth-enable -->

ctxtruth picks the `agent` format by itself when it sees `CLAUDECODE` or `GEMINI_CLI` in the environment, or `CTXTRUTH_FORMAT=agent`.

## As a skill

A skill can carry the same instruction for agents that load skills, for example `.claude/skills/doc-check/SKILL.md`:

<!-- ctxtruth-ignore -->

```md
---
name: doc-check
description: Use after editing AGENTS.md, CLAUDE.md, README, SKILL.md or docs/ to verify every path, script, command and symbol they mention still exists.
---

Run `npx ctxtruth check --fast --format agent <edited docs>`. Each line is a stale claim with its position and, when there is one, the replacement. Fix the docs, not the code, unless the user asked otherwise, and run it again until it reports no stale claims.
```

Skills are in the default targets: any `SKILL.md` under `.claude/skills/`, `.agents/skills/` or `.codex/skills/`, at any depth.
A skill often describes another project (a generic skill, one copied from another repository, the app it scaffolds), so a skill's claims fail only when they are clearly about this repository:

<!-- ctxtruth-disable -->

- A missing path fails when its parent is a specific dir of the repository, at least two levels deep (`.github/workflows/`, `docs/upgrading/`), or a dir of the skill named by a Markdown link (`[checklist](references/checklist.md)`). A path under a dir most projects have (`src/server.ts`, `docs/deploy.md`, `.claude/settings.json`), a vague name (`acme/widgets`, a branch name), a suffix of an existing path and a path mentioned in inline code next to the skill are `unknown`.
- Scripts, `pnpm exec` binaries, symbols and versions a skill names but the repository does not have are `unknown`; a script missing from a workspace package the command names (`pnpm --filter @acme/db gen`) still fails.

<!-- ctxtruth-enable -->

To leave skills out, set `targets` without them, or add them to `ignore`:

<!-- ctxtruth-ignore -->

```json
{
  "ignore": ["**/.claude/skills/**", "**/.agents/skills/**", "**/.codex/skills/**"]
}
```
