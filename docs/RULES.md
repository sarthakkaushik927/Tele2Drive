# Project rules

- Work within this repository. Other open-source checkouts are independent projects.
- TeleDrive is MIT-licensed. Keep the `LICENSE` file, its credit line and the third-party license notices.
- Use Node 24, Corepack and the pinned pnpm version. Keep `pnpm-lock.yaml` synchronized and use `corepack pnpm install --frozen-lockfile` in CI.
- Use React/TSX for renderer components, Tailwind utilities for new styling, and Oxlint for linting. Preserve the existing preload IPC contract.
- Keep code clean and follow SOLID principles. Give modules focused responsibilities, reuse existing logic, and introduce abstractions where they simplify callers or isolate a dependency.
- Add regression tests for behavioral changes. Use Playwright for Electron UI automation and run lint, type checks, and tests before building release packages.
- New Node-side modules use strict TypeScript. `corepack pnpm build:node` generates the CommonJS files used by Electron; keep generated JavaScript out of Git and extend the build and ASAR verification when migrating modules.
- Keep dependencies, generated renderer bundles, vendor binaries, build outputs, local configuration and Telegram credentials out of Git.
- Preserve file contents and previously committed metadata when uploads fail. Never discard dirty cache entries during routine cleanup.
- Bound background tasks and asynchronous queues. Prioritize user transfers over thumbnail and preview work.
- Run `corepack pnpm test:ci` before publishing changes. Run the platform integration and Electron UI tests when their required runtime is available.
- Commit locally after every finished and tested piece of work, one coherent change per commit, so it can be reverted with `git revert <commit>`. Review the staged file list first. Pushing to `main` publishes a release, so push only when the owner asks.
- Report tests accurately. Simulated upload success is distinct from a live Telegram transfer or OS mount test.
- Use the standalone `sarthakkaushik927/Tele2Drive` repository. Publish public packages through the release workflow on `main`.
