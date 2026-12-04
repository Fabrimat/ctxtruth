# Performance benchmark

Wall time and peak memory of `ctxtruth check` on real repositories, for the whole run and for each check on its own.
ctxtruth runs on developer machines, in agent hooks and in CI, often next to builds and other agents, so both numbers matter.

## How to run

```sh
pnpm build
node bench/perf/run.ts --runs 5 path/to/repo [more repos...]
```

For every repository it measures these variants, each in a fresh `node` process, after one warm-up run, and reports the median of `--runs` runs:

- **full**: `check` with the repository's own defaults;
- **index + parse**: every check off, so only the repository index and the Markdown parsing run (the floor of every run);
- **one row per check**: only that check on, the others off.

Wall time is measured from spawning the process to its exit, so it includes Node.js startup.
Peak memory is the `maxRSS` of the measured process (`process.resourceUsage()`), which works on Linux, macOS and Windows.
A run that crashes is reported with its signal, for example `SIGABRT` when V8 runs out of heap.
`--json <file>` writes the rows as JSON, and `--cli <path>` measures another build, for example the one of a base commit.
The variants use a temporary config file (`--config`) and `--untrusted`, so a repository's own `ctxtruth.config.*` is not read.

## Baseline

Measured on 2026-12-04 at ctxtruth `3156cce` (before any performance work), on a shared development server: Intel Core i5-8400 (6 cores), 15 GB RAM, Ubuntu with Linux 7.0, Node.js 26.13, with builds and other agents running (load average around 2.5).
Runs: 5 per variant (3 for orca). No dependencies were installed in the repositories.

| repository                                                        | commit    | tracked files | language                                  |
| ----------------------------------------------------------------- | --------- | ------------: | ----------------------------------------- |
| [Fabrimat/Tulsa](https://github.com/Fabrimat/Tulsa)               | `e4a3559` |           324 | TypeScript                                |
| [Fabrimat/CentralMCP](https://github.com/Fabrimat/CentralMCP)     | `e2a0c8f` |           201 | Go                                        |
| [Fabrimat/LessMemory](https://github.com/Fabrimat/LessMemory)     | `c082154` |            30 | Rust                                      |
| [Fabrimat/Beacon](https://github.com/Fabrimat/Beacon)             | `856ad3d` |           521 | Rust, TypeScript                          |
| [Fabrimat/lesscubicles](https://github.com/Fabrimat/lesscubicles) | `5effa3f` |           142 | TypeScript                                |
| [Fabrimat/orca](https://github.com/Fabrimat/orca)                 | `503e816` |        36,924 | TypeScript monorepo (35,000 source files) |
| ctxtruth                                                          | `3156cce` |           203 | TypeScript                                |

| repo         | full                         | index + parse   | paths           | scripts         | commands        | symbols         | snippets                     | versions        |
| ------------ | ---------------------------- | --------------- | --------------- | --------------- | --------------- | --------------- | ---------------------------- | --------------- |
| Tulsa        | 1069 ms, 222 MB              | 498 ms, 141 MB  | 505 ms, 142 MB  | 499 ms, 142 MB  | 495 ms, 143 MB  | 1061 ms, 224 MB | 496 ms, 132 MB               | 501 ms, 142 MB  |
| CentralMCP   | 669 ms, 176 MB               | 400 ms, 118 MB  | 402 ms, 119 MB  | 400 ms, 118 MB  | 403 ms, 118 MB  | 671 ms, 176 MB  | 399 ms, 118 MB               | 411 ms, 119 MB  |
| LessMemory   | 263 ms, 86 MB                | 264 ms, 86 MB   | 262 ms, 86 MB   | 259 ms, 86 MB   | 268 ms, 86 MB   | 259 ms, 86 MB   | 262 ms, 86 MB                | 261 ms, 86 MB   |
| Beacon       | 1184 ms, 260 MB              | 503 ms, 155 MB  | 545 ms, 162 MB  | 511 ms, 155 MB  | 503 ms, 155 MB  | 975 ms, 225 MB  | 1206 ms, 258 MB              | 538 ms, 156 MB  |
| lesscubicles | 1343 ms, 269 MB              | 606 ms, 167 MB  | 615 ms, 168 MB  | 663 ms, 172 MB  | 627 ms, 170 MB  | 1044 ms, 230 MB | 1194 ms, 262 MB              | 611 ms, 168 MB  |
| ctxtruth     | 1962 ms, 364 MB              | 325 ms, 100 MB  | 329 ms, 101 MB  | 348 ms, 102 MB  | 374 ms, 102 MB  | 774 ms, 169 MB  | 1886 ms, 362 MB              | 328 ms, 100 MB  |
| orca         | crash (SIGABRT) after 73.2 s | 2640 ms, 223 MB | 2770 ms, 229 MB | 2221 ms, 222 MB | 2730 ms, 223 MB | 54.4 s, 754 MB  | crash (SIGABRT) after 21.2 s | 2163 ms, 222 MB |

Where the time goes:

- **orca does not finish.** The `snippets` check type-checks the docs' TypeScript blocks; on orca a block imports the module `orca`, which ctxtruth maps to the root package's entry, so one TypeScript Program loads 14,500 files and V8 aborts at about 2.3 GB. The `symbols` check parses all 35,000 source files (18 s) and then spends another 33 s comparing every unresolved name with every declaration.
- **Markdown parsing and the repository index** are the floor: 0.3 to 0.6 s and 100 to 170 MB on the mid-size repositories. On orca, 1.6 s of the 2.6 s goes to compiling the same target globs again for every file.
- **The TypeScript compiler** costs about 0.2 s and 60 MB to load. It is already loaded lazily, only when there are symbol or snippet claims, but a Go repository with symbol-shaped claims (CentralMCP) loads it to find no TypeScript at all.

## After the performance work

Same machine, repositories and method, at the commit that adds this section; `fast` is `check --fast`, which did not exist before. The paths, scripts, commands and versions checks cost no more than `index + parse` and are left out of this table. Differences of 10% or less on the small repositories are within the noise of a shared server.

| repo         | full                                          | fast                  | index + parse                     | symbols                          | snippets                                       |
| ------------ | --------------------------------------------- | --------------------- | --------------------------------- | -------------------------------- | ---------------------------------------------- |
| Tulsa        | 1069 ms, 222 MB → 980 ms, 213 MB              | n/a → 463 ms, 144 MB  | 498 ms, 141 MB → 488 ms, 142 MB   | 1061 ms, 224 MB → 941 ms, 209 MB | 496 ms, 132 MB → 475 ms, 141 MB                |
| CentralMCP   | 669 ms, 176 MB → 581 ms, 173 MB               | n/a → 370 ms, 121 MB  | 400 ms, 118 MB → 415 ms, 121 MB   | 671 ms, 176 MB → 566 ms, 173 MB  | 399 ms, 118 MB → 402 ms, 121 MB                |
| LessMemory   | 263 ms, 86 MB → 260 ms, 88 MB                 | n/a → 237 ms, 87 MB   | 264 ms, 86 MB → 281 ms, 87 MB     | 259 ms, 86 MB → 269 ms, 87 MB    | 262 ms, 86 MB → 258 ms, 88 MB                  |
| Beacon       | 1184 ms, 260 MB → 1057 ms, 257 MB             | n/a → 505 ms, 165 MB  | 503 ms, 155 MB → 481 ms, 157 MB   | 975 ms, 225 MB → 716 ms, 222 MB  | 1206 ms, 258 MB → 983 ms, 256 MB               |
| lesscubicles | 1343 ms, 269 MB → 1230 ms, 271 MB             | n/a → 585 ms, 171 MB  | 606 ms, 167 MB → 569 ms, 171 MB   | 1044 ms, 230 MB → 891 ms, 227 MB | 1194 ms, 262 MB → 1059 ms, 267 MB              |
| ctxtruth     | 1962 ms, 364 MB → 1888 ms, 361 MB             | n/a → 284 ms, 98 MB   | 325 ms, 100 MB → 296 ms, 98 MB    | 774 ms, 169 MB → 658 ms, 169 MB  | 1886 ms, 362 MB → 1776 ms, 364 MB              |
| orca         | crash (SIGABRT) after 73.2 s → 24.7 s, 416 MB | n/a → 1717 ms, 228 MB | 2640 ms, 223 MB → 1374 ms, 224 MB | 54.4 s, 754 MB → 20.0 s, 430 MB  | crash (SIGABRT) after 21.2 s → 1916 ms, 312 MB |

What changed:

- **No more out-of-memory crash on orca**: a TypeScript Program for the docs' snippets may load at most 5,000 repository files. A larger one is retried snippet by snippet, and a snippet that still needs more is `unknown` ("imports more than 5000 repository files to type-check"). The `orca` snippets were also false positives: `orca` is a plugin API the repository declares with `declare module 'orca'`, so a workspace package name that the repository also declares as an ambient module is no longer mapped to the package's sources.
- **symbols**: rename candidates are bucketed by length (a rename is at most two edits, so other lengths cannot match) and computed once per run instead of once per claim: 54 s to 20 s on orca. The 18 s left are the syntactic parse of 35,000 files.
- **Globs** are compiled once per pattern instead of once per file: `index + parse` on orca went from 2.6 s to 1.4 s.
- **A repository without JS or TS sources** no longer loads the TypeScript compiler for its symbol claims.
- **Node's compile cache** (`module.enableCompileCache()`, as `tsc` does) caches the compiled TypeScript compiler and the other modules in the OS temp dir. `NODE_DISABLE_COMPILE_CACHE=1` turns it off.
- **`--fast`** skips `symbols` and `snippets`, the two checks that load the TypeScript compiler, and **`--checks <ids>`** runs only the named checks. A fast run stays between 0.24 and 0.59 s and 87 and 171 MB on the mid-size repositories, and 1.7 s on orca.

The floor of a run (Node.js, the Markdown parser and the index) is now most of the cost of a fast run. About a third of its memory is V8's young generation: `NODE_OPTIONS=--max-semi-space-size=4` lowered the peak of a fast run on lesscubicles from 176 to 120 MB at the same speed (0.6 s). A rewrite in another language is not needed for these numbers: the slow parts were algorithmic, and what is left is mostly TypeScript's own parser on very large repositories.
