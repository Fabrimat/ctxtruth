# Study: ctxtruth on 26 open-source TypeScript repositories

Rerun on 2026-12-05 with the defaults of the current stack (skills included). Every repository below has an `AGENTS.md` or `CLAUDE.md` at the listed commit. Each one was checked with the default configuration:

```sh
ctxtruth check --untrusted --format json
```

Every clone was fresh and shallow at the pinned commit (`git fetch --depth 1 <url> <sha>`), with hooks disabled, no dependencies installed and no repository code run. Every finding was checked by hand against the repository. No issue or pull request was opened on any of them.

## Totals

- 26 repositories, 940 documents, 17,449 claims: 13,266 verified, 4,140 unknown.
- 43 findings, all true positives (31 distinct problems), 0 false positives.
- 5,296 pages skipped by default: documentation sites (VitePress, Docusaurus, Nuxt Content, TanStack, Next.js, MDX) and historical records, plans and specs, whose claims describe users' projects, past code or planned code. Agent files and skills inside them are still checked.

This is still an in-sample result: the precision rules were developed against these same repositories. The skill rules were also checked on 153 skills planted into 7 hosts (0 findings), 42 of them held out while the rules were written.

### Why the numbers changed

The first study (10 findings) does not reproduce on fresh clones: rerun at the same commits, the commit that published it (`caac93e`) reports 80 findings, as does `main` (`3156cce`), and the stack with skills 84. On react-router the published table says 3 where `caac93e` now reports 21, and the 18 extra are exactly the links to pages named after files, so the first run differed in a way we could not identify. Hand classification gave 46 true and 38 false positives; two of the true positives turned out false once their rule was written (prisma `test/orm/` and `test/fixtures/contract.json` exist in the packages the doc means). Each false-positive class became a rule with tests:

- a link to a page named after a file (`../framework-conventions/root.tsx` for `root.tsx.md`, react-router, 18);
- an extensionless module specifier (`lib/telemetry/track` for `track.ts`, supabase, 3);
- a path that exists below another dir: a package named nearby, another page, a sub-app (n8n, strapi, prisma, 6, two of them first counted as true positives);
- paths of another repository (prisma `docs/drive/` in a link to `prisma/ignite`, supabase "the private `supabase/troubleshooting` repo", 5);
- a list introduced as an example, a placeholder (`nodes/YourService/`), a planned path ("(future)", "may use"), output a run overwrites, and a tracked symlink (`.agents/skills -> ../skills`, TanStack Router).

One true positive is lost: mastra `packages/playground-ui/CLAUDE.md` says business logic lives in `src/domain`, but the dir is `src/domains`; templates elsewhere in the repo have a `src/domain`, so the path is now `unknown`.

The first study ran zod, vitest and TanStack Query with full history and installed dependencies; this rerun installed nothing anywhere.

## Findings

| #     | Repository   | Where                                                                                     | What the doc says                                                                                                     | What the repository has                                                                                 |
| ----- | ------------ | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1     | cal.com      | `AGENTS.md:130`, `CLAUDE.md:130`                                                          | workflow constants in `packages/features/ee/workflows/lib/constants.ts`                                               | No `ee/workflows` dir anywhere                                                                          |
| 2     | langchainjs  | `AGENTS.md:48`                                                                            | `@langchain/standard-tests` lives in `libs/langchain-standard-tests/`                                                 | The package is at `internal/standard-tests/`                                                            |
| 3     | langchainjs  | `AGENTS.md:124`                                                                           | Lint rules are in `.oxlintrc.json`                                                                                    | The file is `.oxlintrc.jsonc` (suggested)                                                               |
| 4     | langchainjs  | `AGENTS.md:438`                                                                           | `pnpm --filter @langchain/core lint:dpdm`                                                                             | `@langchain/core` has no `lint:dpdm` script; only provider packages do                                  |
| 5     | material-ui  | `AGENTS.md:258`                                                                           | `pnpm vale <file1> <file2> ...`                                                                                       | No `vale` script or binary; the root scripts are `valelint` and `vale:fix`                              |
| 6     | payload      | `.agents/skills/audit-dependencies/SKILL.md:10,58,161`                                    | run `.github/workflows/audit-dependencies.sh`                                                                         | No such script; the audit is `scripts/audit-dependencies.mjs` and `.github/actions/audit-dependencies/` |
| 7     | react-router | `.agents/skills/implement-rfc/SKILL.md:143`                                               | future flags doc at `docs/upgrading/future-flags.md`                                                                  | The page is `docs/upgrading/future.md`                                                                  |
| 8     | react-router | `docs/api/rsc/{createCallServer,getRSCStream,RSCHydratedRouter}.md`                       | import `unstable_createCallServer` / `unstable_getRSCStream` from `react-router`                                      | Both are exported only from `react-router/dom` (one root cause, three pages)                            |
| 9     | storybook    | `README.md:193`                                                                           | `yarn lint:md` checks Markdown and code samples                                                                       | No package defines `lint:md`                                                                            |
| 10    | prisma       | `docs/Testing Guide.md:557`                                                               | imports `ResultType` and `Plan` from `@internal/sql-relational-core/types`                                            | That module exports neither (TS2305)                                                                    |
| 11    | prisma       | `docs/architecture docs/subsystems/3. Query Lanes.md:249`                                 | "the core `QueryAST`"                                                                                                 | The class is `QueryAst`; a case-only difference, the weakest finding                                    |
| 12-15 | prisma       | `docs/architecture docs/Package-Layering.md:265-350`                                      | packages `2-sql/4-lanes/sql-lane`, `2-sql/4-lanes/orm-lane`, `2-sql/3-tooling/family`, and `cli/src/pack-assembly.ts` | `4-lanes` has `relational-core` and `sql-builder`, `3-tooling` only `emitter`; no `pack-assembly.ts`    |
| 16    | prisma       | `3. Query Lanes.md:405`                                                                   | `relational-core/src/operations-registry.ts`                                                                          | No such file                                                                                            |
| 17-25 | prisma       | `5. Adapters & Targets.md`, `6. Ecosystem Extensions & Packs.md`, `3. Query Lanes.md:303` | links to 9 ADRs by their old titles (`ADR 023 - Budget evaluation & EXPLAIN policy.md`, ...)                          | 7 were retitled (`ADR 023 - Budget Evaluation.md`); ADR 050 and ADR 070 are gone                        |
| 26    | prisma       | `docs/architecture docs/patterns/{frozen-class-ast,three-layer-polymorphic-ir}.md:62`     | `3-mongo-target/1-mongo-target/src/core/op-factory-call.ts`                                                           | Moved to `src/core/migrations/op-factory-call.ts`                                                       |
| 27    | prisma       | `docs/Error Handling.md:152`                                                              | `framework-components/src/runtime-core.ts`                                                                            | Moved to `framework-components/src/execution/` (suggested)                                              |
| 28    | prisma       | `docs/Testing Guide.md:1096`                                                              | `packages/2-mongo-family/7-runtime/test/setup.ts`                                                                     | No such file                                                                                            |
| 29    | prisma       | `docs/onboarding/Repo-Map-and-Layering.md:4`                                              | `scripts/check-imports.mjs`                                                                                           | No such script                                                                                          |
| 30    | prisma       | `docs/reference/Mongo Pipeline Builder.md:268`                                            | `examples/retail-store/middleware.ts`                                                                                 | `examples/retail-store/` has no `middleware.ts`                                                         |
| 31    | prisma       | `docs/reference/arktype-usage.md:393`                                                     | `packages/2-sql/2-authoring/contract-ts/src/contract.ts`                                                              | `contract-ts` has no `src/contract.ts`                                                                  |

## Per repository

| repository                                                                                                                                  | commit    | docs checked | claims | verified | unknown | findings | skipped site/history pages |
| ------------------------------------------------------------------------------------------------------------------------------------------- | --------- | -----------: | -----: | -------: | ------: | -------: | -------------------------: |
| [anthropics/anthropic-sdk-typescript](https://github.com/anthropics/anthropic-sdk-typescript/tree/04a4c28c70de498d6d0e930e43edb5edb9ac545e) | `04a4c28` |            2 |    143 |      133 |      10 |        0 |                          0 |
| [calcom/cal.com](https://github.com/calcom/cal.com/tree/54343aa685ae8f33159d2f485ec4a57bad5c574a)                                           | `54343aa` |            8 |    386 |      207 |     177 |        2 |                          0 |
| [colinhacks/zod](https://github.com/colinhacks/zod/tree/680d19f7d1e042e55934209caeb79bc843b94f44)                                           | `680d19f` |            5 |    153 |       66 |      87 |        0 |                          0 |
| [elysiajs/elysia](https://github.com/elysiajs/elysia/tree/e037eca710e7ad193be09cc6615ab0dbe54af914)                                         | `e037eca` |            3 |      0 |        0 |       0 |        0 |                          0 |
| [excalidraw/excalidraw](https://github.com/excalidraw/excalidraw/tree/4c37956ba5f04ec342a9d9d5891a38f22c5b7b4e)                             | `4c37956` |            4 |     19 |       16 |       3 |        0 |                          0 |
| [langchain-ai/langchainjs](https://github.com/langchain-ai/langchainjs/tree/bfa3b31fd3136495235984b43287b3c6eff7da3e)                       | `bfa3b31` |            3 |     60 |       49 |       8 |        3 |                          0 |
| [mastra-ai/mastra](https://github.com/mastra-ai/mastra/tree/a9de0d0bd8048819f203da297aa23d095f853b74)                                       | `a9de0d0` |           55 |    599 |      407 |     192 |        0 |                        114 |
| [modelcontextprotocol/typescript-sdk](https://github.com/modelcontextprotocol/typescript-sdk/tree/9bc40e903fde15534ec06ff4c1347d47000dbe16) | `9bc40e9` |            3 |     64 |       55 |       9 |        0 |                         48 |
| [mui/material-ui](https://github.com/mui/material-ui/tree/5c8382298543fed3cab4b398bac93d7e2add47eb)                                         | `5c83822` |           10 |    260 |      215 |      44 |        1 |                        332 |
| [n8n-io/n8n](https://github.com/n8n-io/n8n/tree/a94f5dc8b7a9d1ff41a742ec2efc19fcb4379159)                                                   | `a94f5dc` |          391 |   2657 |     2242 |     415 |        0 |                          1 |
| [nuxt/nuxt](https://github.com/nuxt/nuxt/tree/230a44767c329c69362242b8375faaac2800f8fa)                                                     | `230a447` |            2 |      0 |        0 |       0 |        0 |                        254 |
| [openai/openai-agents-js](https://github.com/openai/openai-agents-js/tree/9687b544c8c873080e6ff7e7d294c0b353cd9ab6)                         | `9687b54` |           18 |    401 |      333 |      68 |        0 |                          5 |
| [payloadcms/payload](https://github.com/payloadcms/payload/tree/73d3dd897381a851ff1708bbde19444d1a0c5b43)                                   | `73d3dd8` |           12 |    340 |      226 |     111 |        3 |                          0 |
| [prisma/prisma](https://github.com/prisma/prisma/tree/42fcd25bfa18e117264e1ec49b5621e9bf8e6b95)                                             | `42fcd25` |           91 |   7386 |     5580 |    1777 |       29 |                        234 |
| [remix-run/react-router](https://github.com/remix-run/react-router/tree/9da0ec9f3e68053d8deb6c6ee4a8d36f809f9335)                           | `9da0ec9` |          216 |   2770 |     1997 |     769 |        4 |                          0 |
| [storybookjs/storybook](https://github.com/storybookjs/storybook/tree/029657fb08db79466da879cdcf6ebc21dca097ee)                             | `029657f` |           33 |    184 |      131 |      52 |        1 |                        679 |
| [strapi/strapi](https://github.com/strapi/strapi/tree/5d80453d70115cf954416708e95ac7cdabf6479a)                                             | `5d80453` |            5 |    106 |       85 |      21 |        0 |                        142 |
| [supabase/supabase](https://github.com/supabase/supabase/tree/09a4374b14618659fea35395608bb70a414275b7)                                     | `09a4374` |           33 |   1164 |      918 |     246 |        0 |                          0 |
| [sveltejs/svelte](https://github.com/sveltejs/svelte/tree/40bb08482f4857d91221638dec544a532bc35389)                                         | `40bb084` |            3 |     22 |       13 |       9 |        0 |                          0 |
| [TanStack/query](https://github.com/TanStack/query/tree/ee47993724e5b71e65d9f38ae416367d2dd18395)                                           | `ee47993` |            2 |      3 |        3 |       0 |        0 |                       1658 |
| [TanStack/router](https://github.com/TanStack/router/tree/7a0672503857283614799a0b480f4a82110e5ab6)                                         | `7a06725` |           15 |     83 |       76 |       7 |        0 |                        247 |
| [TanStack/table](https://github.com/TanStack/table/tree/95c4768496c07b45b1e65d8e33c3291ac66eae9b)                                           | `95c4768` |            2 |     10 |        5 |       5 |        0 |                       1262 |
| [unjs/nitro](https://github.com/unjs/nitro/tree/9d34a3c1ae5f798209d0b7c9f18a5c8e0cbe739d)                                                   | `9d34a3c` |            3 |    102 |       95 |       7 |        0 |                         94 |
| [vercel/ai](https://github.com/vercel/ai/tree/8a5233b15b1e69573d63faee6cd0014559252ee4)                                                     | `8a5233b` |            4 |    114 |       85 |      29 |        0 |                          0 |
| [vitest-dev/vitest](https://github.com/vitest-dev/vitest/tree/3a8289ac382ff72e7c33345b4847d839e9c3d676)                                     | `3a8289a` |            5 |    145 |      120 |      25 |        0 |                        226 |
| [withastro/astro](https://github.com/withastro/astro/tree/484822fbba652745c4f2da5ef434a350203578e2)                                         | `484822f` |           12 |    278 |      209 |      69 |        0 |                          0 |

## History

`ctxtruth history` over the last 100 (zod), 60 (vitest) and 40 (TanStack Query) first-parent commits, in the first study, recorded no stale episode: their agent docs were accurate at every commit walked. It was not rerun.
