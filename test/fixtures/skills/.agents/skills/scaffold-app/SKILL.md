---
name: scaffold-app
description: Scaffold a new web app for a customer, outside this repository.
---

# Scaffold an app

Create the app, then edit `src/server.ts` and `docs/deploy.md` in it.
Put the agent settings in `.claude/settings.json` and see `references/schema.md` for the data model.

```bash
cd "$PROJECT_DIR"
pnpm dev
pnpm exec vite build
```

The app pins `zod@3`, calls `formatTimeStamp()` and `Config.reload()`, and is published as `acme/widgets`.
Its CI lives in `docs/ci/chore/build`.
