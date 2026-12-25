/** Reply of `desktop.restartApp`; `serve` hosts are restarted by their supervisor or service. */
export type DesktopAppRestartResult =
  | { restarting: true }
  | { restarting: false; reason: 'no-desktop' | 'serve' }
