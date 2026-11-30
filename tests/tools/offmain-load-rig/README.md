# Off-main step 0 load rig

Measures how busy Electron main is, what keeps it busy (runtime work vs Electron-only shell work vs GC), and what ran in main between a focused keystroke and its echo whenever the echo took more than 50 ms. Nothing here changes product code: all instrumentation is loaded into the rig's own copy with `electron -r rig-main-preload.cjs`, behind the rig's env switches.

## Run

```sh
# once: an e2e-mode build in out/
pnpm run build:packages && node config/scripts/desktop-build/execution/run-electron-vite-build.mjs --mode e2e && pnpm run ensure:electron-runtime
# one launch: proves the copy stays hidden and no keychain/credential dialog appears
node tests/tools/offmain-load-rig/rig-smoke-launch.mjs <work-root>
# three interleaved rounds over the small, ~300 and ~1,900-workspace profiles
node tests/tools/offmain-load-rig/run-offmain-rounds.mjs --rounds 3 [-- --work-root <dir>]
node tests/tools/offmain-load-rig/analyze-offmain-load.mjs <work-root>
node tests/tools/offmain-load-rig/summarize-offmain-load.mjs <work-root> > summary.md
```

Default work root: `~/orca-lanes/offmain-step0-rig`. Every launched PID goes to `<work-root>/pids.ndjson`; the rig stops only those (the app by PID, the daemons it verified from their pid records).

## What a run does

- Copies a seeded profile (built once through the app's own APIs from the fleet gate's synthetic corpus: `small` = 100 worktrees, `p300` = 300 workspaces with 280 chats and 30 terminals at rest, `p1900` = the fleet gate's 1,900 workspaces, 1,800 chats, 200 terminals).
- Launches the built app hidden (`ORCA_BACKGROUND_LAUNCH=1`), with its own `ORCA_DEV_USER_DATA_PATH`, the real HOME, `--password-store=basic --use-mock-keychain`, `ORCA_DAEMON_MAX_HOST_TERMINALS=2048`. On macOS the copy is kept out of App Nap (`ORCA_OFFMAIN_RIG_ALLOW_APP_NAP=1` keeps the nap for an A/B): a napped hidden copy starves libuv for 0.4-0.8 s at a time, which a user typing into a frontmost Orca never sees.
- Opens a focused terminal running `cat` (Windows: `echo-raw.mjs`, a raw-mode echo) and types one key at a time through `window.api.pty.write`, timing each echo as the renderer receives it.
- Windows, each with fresh load: `idle` (5 min, no probes), `idle-profiled`, `idle-native`, `s10x5` (10 storm terminals at 24 KB/s + 5 streaming chats), `s10x5-noprobe`, `s10x5-stall200` (a 200 ms synchronous stall injected every 2 s), `s10x5-browser` (a real web page split beside the focused pane), `s10x5-native`, `s25x25` (0.6 MB/s), `terminal-create`, and a restore burst (quit with 25+25 running, relaunch, continue the chats).
- Chats run the real native-chat launch path with an absolute `claude` override pointing at `streaming-claude-stub.cjs` (synthetic stream-json: 20 text deltas/s, a tool call every 4 s). Storm terminals run `storm-output.mjs` (synthetic coloured log lines, spinner redraws, titles) in real daemon PTYs. Both are synthetic content through the real paths, not recorded agent output.

## Probes (rig only)

- `rig-main-preload.cjs`: timing spans at main's entry points (IPC dispatch and invoke handlers, socket `data` events, timers and immediates), the focused pty's input arrival, daemon write and echo forward, GC entries, event-loop delay, and per window a V8 CPU profile (250 us) and a sampling heap profile.
- `rig-native-sample.mjs` (macOS): `sample` of the main thread, classed by reliable markers only (libuv/JS entry vs Chromium native), because Electron Framework is only partly symbolized.
- `s10x5-trace`: a Chromium trace of the window (`contentTracing`); `main-thread-trace-tasks.py` lists the browser main thread's longest tasks, to tell a long native task from an idle gap.
- `rig-machine-load.mjs`: background load beside a run (total CPU %, other processes' CPU %, free memory), joined to each window by the summary.
- `offmain-load-classes.mjs`: which source paths are runtime (moves to orcad), shell (stays in main) or host.
- Windows with the native sampler or V8 profile on are for attribution; their latencies include the probes' cost. `s10x5-noprobe` is the clean latency base.
