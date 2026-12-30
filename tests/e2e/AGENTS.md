# E2E Tests

## Build and Run

- Run `ORCA_BACKGROUND_LAUNCH=1 pnpm run test:e2e <spec>` directly. Setup prepares the
  CLI and builds with `--mode e2e` to expose `window.__store`. Local builds can reuse
  unchanged Electron targets, including across worktrees.
- For spec-only reruns, add `SKIP_BUILD=1` while the outputs are current. After app edits
  or a timeout waiting for `window.__store`, rerun without `SKIP_BUILD` before changing
  the harness.

## Choose the Test Boundary

- Test pure store logic in `src/renderer/src/store/slices/*.test.ts` with
  `createTestAppStore()`. Use E2E for real UI events, IPC, persistence/restarts, or
  Electron lifecycle interactions.
- Use `window.__store` for setup; assert user-visible behavior through the DOM
  (`getByRole`, `toBeVisible`, `toHaveText`). Writing state and reading it back cannot
  catch broken rendering. This applies to hidden CDP-driven renderers too.

## Layout Changes

- Terminal-topology refactors must preserve behavior or fix a named bug. The retired
  layout-oracle and parity programs provide no current automated regression gate.
- Inspect a profile with
  `node config/scripts/static-analysis/repository-layout/check-workspace-layout-rules.mjs <userDataDir>`.
