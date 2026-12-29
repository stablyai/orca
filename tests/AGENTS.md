# Automated App Launches

- Set `ORCA_BACKGROUND_LAUNCH=1` for all tests and agent-launched apps. Use
  [`orca-app.ts`](e2e/desktop/electron-fixtures/orca-app.ts) / [`orca-restart.ts`](e2e/desktop/electron-fixtures/orca-restart.ts);
  raw `electron.launch()` calls must pass the env explicitly.
- These fixtures hide the desktop keyring and real agent programs: put stand-ins on `PATH` through `launchEnv`, and spread `detachedDesktopSession()` into raw launches.
- Keep windows hidden and drive renderers through Playwright CDP. Never reveal windows,
  steal focus, or activate the app on the user's desktop. `@headful` is for tests requiring
  real pixels; it does not authorize foreground activation. Never set `ORCA_E2E_FOREGROUND=1`
  on the desktop.
- Run native-focus and visible-window tests only on an isolated display or CI.
- Rebuild modified launch-policy code before launching; stale wrappers are unsafe.
