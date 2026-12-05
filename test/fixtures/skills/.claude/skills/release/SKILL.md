---
name: release
description: Cut a release of this repository.
---

# Release

1. Run `pnpm build` and `pnpm test`; the entry is `src/index.ts`.
2. Follow [the notes](references/notes.md) and [the checklist](references/checklist.md).
3. Trigger `.github/workflows/release.yml`, which tags the commit.
