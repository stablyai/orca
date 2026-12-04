# `<webview>` principal-lifetime trace

Evidence for the unasked external-app launch in
`src/main/browser/guest-lifecycle/prompts/browser-external-app-launch.ts`. A saved "Always allow"
lets a tab's own committed main frame open its app as the page loads. That is safe only if no
navigation attempt made by the frame's previous document (U) can be read as coming from the newly
committed, allowed document (G).

The trace runs a real `<webview>` in Electron. U fires main-frame navigations to an external
scheme while the same frame navigates to G, and every attempt main sees is classified by its
initiator and timing.

- **held**: the server holds G's response until main has seen at least 3 attempts from U, then
  releases it. Chromium replaces the frame's pending navigation with each later attempt, so G is
  aborted rather than committed. The variant passes when every rep held and no attempt from U was
  read as G.
- **commit-race**: U's attempts are aimed at G's response and commit; each retry moves them 2 ms
  later until G commits. The variant passes when G commits in every rep, no attempt from U is read
  as G, and G's own attempt after its commit is credited to G. Arming U's timers is setup, not
  under test: when U does not answer that step, U is loaded again and the try is redone
  (`setupRetries`).

Variants: G loaded by `loadURL` or by the page itself × same-site or cross-site G × delay 0, 20,
80 or 250 ms × an attempt every 1 or 15 ms, with 5 reps each.

## Results

Verified on Electron 45.4.1 / Chromium 156.0.8078.100 (macOS):

- `held-variants.txt`: 32/32 variants pass. Across 160 reps G was aborted after attempts from U in
  every rep (it never committed), and no attempt from U was read as G.
- `commit-race-variants.txt`: 32/32 variants pass. G committed in 160/160 reps (351 tries), with
  251 attempts from U inside the commit window. No attempt from U was read as G, G's own attempt
  was credited in 160/160 reps, and cross-site variants swapped process in 80 reps.

Not covered: back/forward cache restores, prerendered or speculative frames, history traversals,
and other Electron versions. Rerun on every Electron upgrade:

```sh
ORCA_BACKGROUND_LAUNCH=1 TRACE_MODES=held node_modules/.bin/electron tests/tools/webview-principal-trace/webview-principal-trace.cjs
ORCA_BACKGROUND_LAUNCH=1 TRACE_MODES=commit-race node_modules/.bin/electron tests/tools/webview-principal-trace/webview-principal-trace.cjs
```

The script exits 0 only when every variant passes, and prints where it wrote its log. It exits
non-zero when a setting selects nothing to check (`TRACE_ONLY` matching no variant, a `TRACE_REPS`
that is not a positive integer, an unknown `TRACE_MODES` entry) or when setup fails.
