# win-update-e2e — packaged NSIS update proof harness

**Windows only.** Given two Orca Windows installers (version N and N+1), this
harness performs a real silent update and proves, with machine-checkable
assertions, what happens to the terminal **daemon** and its **sessions** across
the update — and whether any console/terminal window flashes.

> **Companion harness:** proving the daemon survives a **crash** of the main
> process (GitHub #7742), rather than an update, lives in
> [`tests/tools/win-crash-survival-e2e`](../win-crash-survival-e2e/README.md). It reuses
> the shared modules in this directory (app driver, daemon discovery, PowerShell
> runner, platform guard, table renderer).

Source checks alone cannot establish what an installed Windows update does to
live terminals. This harness checks the packaged artifacts with independent
instruments:

- **Window visibility is measured by window enumeration + owner/canary
  attribution — never by conhost command-line heuristics.** See the native
  enumeration in `window-enum.ps1`.
- **Interactivity is proven by execution, not by result-shape.** Typed commands
  write sentinel **files**; the harness checks the files. A command that "runs
  and returns correct output" but flashes a window is still caught, because the
  window watch runs independently.
- **The daemon is identified by command-line marker, never by exe name.** With
  `ELECTRON_RUN_AS_NODE` the daemon image is `Orca.exe`; a relocated
  host may be a differently-named copied binary. See `daemon-processes.mjs`.
- **Each run uses an isolated userData dir** so its daemon's socket/token path
  is unique and never collides with the many other daemons a dev box or CI
  runner can host.

## Usage

```
pnpm win-update-e2e --from <setup.exe> --to <setup.exe> --expect <profile>
# or download release assets via gh (one call each):
pnpm win-update-e2e --from-release v1.4.124-rc.9 --to-release v1.4.125-rc.1 --expect cold-restore
```

Or directly: `node tests/tools/win-update-e2e/run.mjs --from ... --to ... --expect ...`

### Flags

| Flag                                          | Meaning                                                              |
| --------------------------------------------- | -------------------------------------------------------------------- |
| `--from <path>` / `--to <path>`               | Local `orca-windows-setup.exe` for base (N) / update (N+1)           |
| `--from-release <tag>` / `--to-release <tag>` | Download the setup asset from a GitHub release tag via `gh`          |
| `--expect cold-restore \| survival`           | Assertion profile (required)                                         |
| `--install-dir <path>`                        | Isolated-install mode (see below) — install into `<path>`            |
| `--asset-pattern <glob>`                      | gh asset glob (default `*windows-setup.exe`)                         |
| `--updated`                                   | Simulate a new native handoff (`--updated --orca-update-handoff /S`) |
| `--soak-seconds <n>`                          | Post-relaunch window-watch soak (default `180`)                      |
| `--keep-install`                              | Skip teardown/uninstall for debugging (ignored in isolated)          |

### Profiles

- **`cold-restore`** — the installer's path sweep kills the in-dir daemon, so:
  old daemon PID is **dead**, a **fresh** daemon exists, a new terminal is
  interactive, and **zero** unexpected console/terminal windows appear.
- **`survival`** — daemon PID **unchanged** across the update, marker process
  **still alive**, the pre-update session still interactive (typed input
  echoes, Ctrl+C interrupts), and **zero** unexpected windows.

Pick the profile that matches the base/update pair under test (e.g. `--expect survival`).

## Safety

This harness installs, overwrites, and can uninstall a real app. These guards
protect a developer's machine; a clean CI/VM is unaffected by them:

- **Pre-existing app process → hard refusal.** If an Orca _app_ process (not a
  daemon) is already running from any folder, the run aborts and prints the
  offending PIDs, in isolated mode too. The uninstaller force-kills every `Orca.exe`
  and `orca-terminal-daemon.exe` of the current user by name, not by folder
  (`customUnInstall` in `config/nsis/orca-installer-hooks.nsh`).
- **Pre-existing terminal daemon → hard refusal when teardown will uninstall.** A
  daemon running as one of those two names would be killed with its terminals. With
  `--keep-install` or `--allow-existing-install` over an existing install (default
  mode only), teardown does not uninstall, so this is only a warning.
- **These checks run once, at the start.** Do not start another Orca on the same
  account during a run: teardown would kill it.
- **Pre-existing install → refusal unless `--allow-existing-install`.** If an
  Orca install already exists under `%LOCALAPPDATA%\Programs`, the run refuses,
  because installing N then N+1 would silently overwrite that build and leave
  the `--to` version behind. Pass `--allow-existing-install` to proceed anyway.
- **Registered per-user install + `--install-dir` → hard refusal.** See
  [Isolated install mode](#isolated-install-mode).

Uninstall behavior at teardown follows ownership:

- **No pre-existing install** (harness fully owns it): teardown silently
  uninstalls, unless `--keep-install`.
- **`--allow-existing-install` was used** (an install existed first): teardown
  does **not** uninstall — removing a build the harness did not place would be
  wrong. It prints a prominent note that the machine now has the `--to` version
  and the prior build was not restored.

## Isolated install mode

On a clean CI/VM the harness installs into the default per-user location
(`%LOCALAPPDATA%\Programs\Orca`). **Isolated mode** (`--install-dir <path>`)
installs into a separate directory instead.

**It does not protect a real install.** Before installing to `/D`, the oneClick
installer uninstalls the per-user install registered in HKCU: on a developer's box
that deletes the real Orca and stops its running app. Preflight therefore refuses
isolated mode while an uninstaller is registered whose target is outside
`--install-dir` (the same values `uninstallOldVersion` in
`node_modules/app-builder-lib/templates/nsis/include/installUtil.nsh` acts on), and
fails closed if the registry query fails. It does not check that the uninstaller
still exists, so a stale registration also refuses until its HKCU keys are removed by
hand. Run the harness on a CI runner or VM.

**The /D mechanism.** electron-builder's NSIS honors the standard NSIS `/D=<path>`
override for the install _directory_ (`node_modules/app-builder-lib/templates/nsis/multiUser.nsh`).
`/D` is special: it must be the **last** argument and **cannot be quoted**, so the
path must be absolute and **spaces-free** (validated by `validateInstallDir`). The
installer's kill-sweep only matches processes under its own `$INSTDIR`, but the
uninstall of the registered install described above still reaches that install, and
the teardown uninstall kills Orca processes by name (see [Safety](#safety)).

**Why registry/shortcut backup-restore exists.** `/D` relocates _files only_.
Regardless of `/D`, the installer writes `InstallLocation` + the uninstall entry to
the **same per-user HKCU keys** as the real install
(`HKCU\Software\<APP_GUID>` and
`HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\<key>`,
`node_modules/app-builder-lib/templates/nsis/include/installer.nsh`) and rewrites the
Start Menu / Desktop shortcuts. Left behind, those entries would point at the test
directory (preflight refuses any registration outside `--install-dir`, so what is
backed up is a prior harness install). So isolated mode, before installing:

1. **Snapshots** the shared state (`registry-shortcut-backup.mjs`): `reg export`s
   each existing key to `.reg` files, copies the Orca `*.lnk` shortcuts, and records
   a manifest (which keys/shortcuts existed, the pre-run `InstallLocation`).
2. Runs the full install → update → assert proof against the isolated directory.
3. **Always restores** at teardown (a `try/finally` wraps everything after the
   snapshot): `reg import`s keys that pre-existed, `reg delete`s keys the test
   created, copies shortcuts back / deletes test-created ones, then **re-reads
   `InstallLocation` and verifies** it matches the snapshot. On mismatch it prints a
   loud block with the exact manual `reg import` command to recover. Isolated
   teardown **always** uninstalls the test install (the harness owns the directory)
   and removes the directory if empty — `--keep-install` is ignored.

**Residual risk.** The backup/restore covers `InstallLocation`, the uninstall entry,
and the Orca shortcuts — the state that steers a future update and the user-visible
launchers. It does **not** attempt to snapshot auto-update state files under the real
install's `userData` (the harness uses an isolated `userData` throughout, so it never
writes there), and it cannot restore state if the machine loses power mid-teardown
(re-run with a valid `--install-dir` to let restore complete, or run the printed
`reg import` by hand). The `.reg` backups live under the run's temp dir until a
successful teardown removes it.

**Example.**

```
pnpm win-update-e2e \
  --from-release v1.4.124-rc.9 --to-release v1.4.125-rc.1 \
  --expect cold-restore --install-dir C:\OrcaE2E
```

Read-only, touches nothing — print what isolated mode would snapshot on this machine:

```
node tests/tools/win-update-e2e/registry-shortcut-backup.mjs
```

## What it does

1. **Preflight** — assert win32; warn if elevated; **refuse** to run if a
   pre-existing Orca _app_ process (not a daemon) is running that the harness
   did not start (it is printed and the run aborts), or a pre-existing daemon that
   the teardown uninstall would kill; with `--install-dir`, **refuse** if a per-user
   install is registered outside it; snapshot the baseline set of visible top-level
   windows.
2. **Install N** silently (`<setup.exe> /S`) and locate `Orca.exe`.
3. **Launch** the installed app (Playwright `_electron`, isolated userData),
   create ≥2 terminals, start a **marker** in one: a `powershell` loop that sets
   a unique window-title **canary**, records its PID, and heartbeats a file.
4. **Record** the daemon PID (scoped pid-file + live-process scan), marker PID,
   and session tab ids.
5. **Close** the app normally; verify the detached daemon is still alive.
6. **Start the window watch** — a background PowerShell loop polling visible
   top-level windows every 500ms, diffing against baseline, recording every new
   window (and title change) to a JSONL log through the update and soak.
7. **Install N+1** silently (the update).
8. **Relaunch** the app.
9. **Assert** per profile, then print a PASS/FAIL/INFO evidence table.
10. **Teardown** (unless `--keep-install`) — close app, kill only harness-created
    processes, silent-uninstall.

Exit code is `0` when every non-informational assertion passes, else `1`
(`2` for a CLI usage error).

## Standalone instrument self-tests (no installers needed)

Each probe module runs on its own so the harness's own instruments are testable:

```
# Opens a real transient console window and asserts the watch catches it:
node tests/tools/win-update-e2e/window-watch.mjs --selftest

# Read-only: list daemon processes + PID files on this machine:
node tests/tools/win-update-e2e/daemon-processes.mjs [--user-data <dir>] [--scope <substr>]

# Emit the current visible-window snapshot as JSON:
powershell -File tests/tools/win-update-e2e/window-enum.ps1
```

## Files

| File                           | Responsibility                                                                |
| ------------------------------ | ----------------------------------------------------------------------------- |
| `run.mjs`                      | Orchestrator + CLI entry                                                      |
| `cli-args.mjs`                 | Argument parsing / validation                                                 |
| `preflight.mjs`                | win32/elevation checks, running-Orca refusal, baseline snapshot               |
| `installer-steps.mjs`          | Silent install/update/uninstall, exe discovery, gh download                   |
| `registry-shortcut-backup.mjs` | Isolated mode: snapshot/restore the shared HKCU keys + Orca shortcuts         |
| `app-driver.mjs`               | Playwright Electron launch + terminal driving (production-safe DOM selectors) |
| `interactivity-probes.mjs`     | Sentinel-file echo / heartbeat / Ctrl+C probes                                |
| `daemon-processes.mjs`         | Daemon PID discovery (command-line marker + pid file), scoped                 |
| `window-enum.ps1`              | Shared visible-top-level-window enumerator (P/Invoke `EnumWindows`)           |
| `window-watch.ps1`             | Background baseline-diff watch loop → JSONL                                   |
| `window-watch.mjs`             | Node wrapper: start/stop watch, `--selftest`, baseline capture                |
| `assertions.mjs`               | Window-event classification + profile PASS/FAIL table                         |
| `platform-guard.mjs`           | `assertWin32`, elevation detection                                            |
| `powershell-runner.mjs`        | Windows PowerShell 5.1 spawn helpers                                          |

## Known limitations

- The daemon-log assertion is informational when `<userData>/logs/daemon.log`
  is absent. When present, it fails on `uncaught-exception-fatal` records,
  `client-hello-rejected` records with reason `invalid-token`, and non-JSON
  lines containing `FATAL`. Suppressed exceptions are only counted.
- The harness assumes the packaged main honors `ORCA_E2E_USER_DATA_DIR` to
  relocate userData; verify this against a real packaged build.

## Update scenario matrix

No workflow runs this matrix any more (the branch-build workflow that did was retired). To run it,
build this branch's installers (N, N+1, N+2, one with main's process check, one with the check
trace), then run `scenarios.mjs` plus two `run.mjs` passes on a disposable runner. Every update
runs the real setup.exe. New-to-new native handoffs, including `run.mjs --updated`, send
`--updated --orca-update-handoff /S`. Transitional old-client steps keep `--updated /S`, as does
the separate external-busy scenario, which requires exactly 1618 and an unchanged installation
with the app still alive. `--force-run` is omitted because it would start the app with the runner's
real profile, so each step launches the installed app itself. It covers: a transitional update
from a release, one leftover install-folder process
(main's check vs this branch's), a fallback daemon in the install folder (`--daemon-fallback`), the
relocated daemon surviving (`--updated`), a process the installer cannot end, two updates in a
row, and a manual install with Orca running (the prompt is answered through
`installer-dialog.ps1`). `scenarios.mjs` writes `scenarios.md`/`scenarios.json` to `--out`
(default `artifacts/scenarios`).

### Legacy compatibility remains a release gate

An already-running unpatched client can invoke install-on-quit with the same unmarked
`--updated /S` arguments as an external updater. If any process remains under the installation,
the guarded installer returns 1618 without publishing `install.lock` or terminating it, even
when the main app has exited. The transitional scenario deliberately retains its successful
upgrade/replacement/helper-exit assertions; the lingering-helper step currently fails them.
Adding the new marker there would conceal that unresolved compatibility issue. A green native
new-to-new or external-busy test does not resolve it. A staged handoff-capable bridge alone also
does not cover clients that skip the bridge; maintainers must decide how those clients transition.
No release routing or admission exception is implemented by this harness change.
