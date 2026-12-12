/** Where the window runs; Windows release strings look like `10.0.22631`. */
export type WindowCornerHost = { platform: NodeJS.Platform; osRelease: string }

// Why: DWM rounds a window's corners from Windows 11 (build 22000); Windows 10 leaves them square.
const WINDOWS_CORNER_ROUNDING_MIN_BUILD = 22000

/** Whether the OS clips the window to rounded corners itself, so a rounded card inside it needs no square fallback. */
export function hostRoundsWindowCorners(host: WindowCornerHost): boolean {
  if (host.platform !== 'win32') {
    return true
  }
  const build = Number(host.osRelease.split('.')[2])
  // An unreadable release keeps the rounded card: only a Windows known to be square loses it.
  return !(build > 0 && build < WINDOWS_CORNER_ROUNDING_MIN_BUILD)
}
