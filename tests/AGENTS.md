# Automated App Launches

- Launch through [`orca-app.ts`](e2e/desktop/electron-fixtures/orca-app.ts) / [`orca-restart.ts`](e2e/desktop/electron-fixtures/orca-restart.ts); a raw `electron.launch()` must pass `ORCA_BACKGROUND_LAUNCH=1` in its env explicitly.
- `@headful` is for tests that need real pixels; it does not authorize foreground activation. Never set `ORCA_E2E_FOREGROUND=1` on the desktop.
