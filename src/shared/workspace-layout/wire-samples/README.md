# Layout wire samples

Recorded `session.tabs` rows, `layout.subscribe` frames and `layout.apply` requests, one directory per wire version.

- **Append-only.** Never edit or delete a recorded directory. When the wire changes, set `RECORDING` in `wire-samples.test.ts` to a new name (`after-<last shipped release>`) and run `ORCA_RECORD_WIRE_SAMPLES=1 pnpm test src/shared/workspace-layout/wire-samples/wire-samples.test.ts`, then `pnpm exec oxfmt --write` the new directory. The recorder refuses to write into an existing directory.
- **Today reads every recording** (`wire-samples.test.ts`): each `layout.apply` request parses, each frame stream reads and folds into a layout, and today's `session.tabs` rows still carry every recorded field.
- **The last release reads today's recordings** (`config/scripts/ci/layout-owner/check-wire-samples-with-release.mjs`, run by the layout-owner switch-on lane): the release's frame and `layout.apply` readers run on every recording. Bump the tag in the lane when a release ships. Old clients read `session.tabs` through store-bound code, so that direction is covered by `tests/layout-owner-e2e/layout-compat-old-phone-on-new-server.spec.ts`.
