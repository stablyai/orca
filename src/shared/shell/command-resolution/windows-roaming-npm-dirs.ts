import { win32 } from 'node:path'

const WINDOWS_DRIVE_ABSOLUTE_RE = /^[A-Za-z]:[\\/]/
const WINDOWS_UNC_SHARE_RE = /^[\\/]{2}(?![.?][\\/])[^\\/]+[\\/][^\\/]+/

function isCompleteWindowsPath(pathValue: string): boolean {
  return WINDOWS_DRIVE_ABSOLUTE_RE.test(pathValue) || WINDOWS_UNC_SHARE_RE.test(pathValue)
}

/** Case-insensitive lookup so Windows `AppData`/`APPDATA` behave identically; `null` disables fallback. */
export function readWindowsAppDataEnv(
  appDataEnv?: string | null,
  env: Readonly<Record<string, string | undefined>> = process.env
): string | null {
  if (appDataEnv !== undefined) {
    return appDataEnv
  }
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === 'appdata' && value !== undefined) {
      return value
    }
  }
  return null
}

/** Order redirected Windows `%APPDATA%\<sub?>` ahead of `<homePath>\AppData\Roaming\<sub>`, deduped. */
export function windowsRoamingSubdirectories(
  homePath: string,
  subdirectory: string,
  appDataEnv?: string | null
): string[] {
  const candidates: string[] = []
  const rawAppData = readWindowsAppDataEnv(appDataEnv)?.trim()
  if (rawAppData && isCompleteWindowsPath(rawAppData)) {
    candidates.push(win32.join(rawAppData, subdirectory))
  }
  const trimmedHome = homePath.trim()
  if (trimmedHome && isCompleteWindowsPath(trimmedHome)) {
    candidates.push(win32.join(trimmedHome, 'AppData', 'Roaming', subdirectory))
  }
  const seen = new Set<string>()
  const directories: string[] = []
  for (const directory of candidates) {
    const key = win32.normalize(directory).toLowerCase()
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    directories.push(directory)
  }
  return directories
}

/** Prefer redirected Windows `%APPDATA%\npm`, keeping `<homePath>\AppData\Roaming\npm` as a deduped fallback. */
export function windowsRoamingNpmDirectories(
  homePath: string,
  appDataEnv?: string | null
): string[] {
  return windowsRoamingSubdirectories(homePath, 'npm', appDataEnv)
}
