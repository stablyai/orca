import { parseWslUncPath } from '../../file-access/wsl-paths'

const KIRO_V2_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/i
const KIRO_V3_DIR = /^sess_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function normalizeAiVaultResumeFilePath(
  filePath: string | undefined,
  platform: NodeJS.Platform
): string | undefined {
  if (!filePath || platform !== 'linux') {
    return filePath
  }
  return parseWslUncPath(filePath)?.linuxPath ?? filePath
}

export function getAiVaultResumeCodexHome(
  codexHome: string | null,
  platform: NodeJS.Platform
): string | null {
  // Translate WSL UNC Codex homes to POSIX only for Linux targets.
  if (!codexHome || platform !== 'linux') {
    return codexHome
  }
  return parseWslUncPath(codexHome)?.linuxPath ?? codexHome
}

/** Derive the Kiro home containing a V2 (`<home>/sessions/cli/<uuid>.json`) or V3 (`<home>/sessions/<hash>/sess_<uuid>/session.json`) manifest. */
export function kiroHomeFromSessionFilePath(filePath: string | undefined): string | null {
  const trimmed = filePath?.trim()
  if (!trimmed) {
    return null
  }
  const parts = trimmed.split(/[\\/]/)
  const fileName = parts.at(-1) ?? ''
  const parent = parts.at(-2) ?? ''
  let tailSegments: number | null = null
  if (
    fileName === 'session.json' &&
    KIRO_V3_DIR.test(parent) &&
    parts.length >= 5 &&
    parts.at(-4)?.toLowerCase() === 'sessions'
  ) {
    tailSegments = 4
  } else if (
    KIRO_V2_FILE.test(fileName) &&
    parent.toLowerCase() === 'cli' &&
    parts.length >= 4 &&
    parts.at(-3)?.toLowerCase() === 'sessions'
  ) {
    tailSegments = 3
  }
  if (tailSegments === null) {
    return null
  }
  const suffixLength = parts.slice(-tailSegments).join('/').length + 1
  const home = trimmed.slice(0, trimmed.length - suffixLength).replace(/[\\/]+$/, '')
  return home && home !== '/' && !/^[A-Za-z]:$/.test(home) ? home : null
}

/** Derive the Freehand home containing a `<home>/sessions/<session-id>/session.json` manifest. */
export function freehandHomeFromSessionFilePath(filePath: string | undefined): string | null {
  const trimmed = filePath?.trim()
  if (!trimmed) {
    return null
  }
  const parts = trimmed.split(/[\\/]/)
  const fileName = parts.at(-1) ?? ''
  const sessionDir = parts.at(-2) ?? ''
  if (
    fileName !== 'session.json' ||
    !sessionDir ||
    sessionDir === '.' ||
    sessionDir === '..' ||
    parts.length < 4 ||
    parts.at(-3)?.toLowerCase() !== 'sessions'
  ) {
    return null
  }
  const suffixLength = parts.slice(-3).join('/').length + 1
  const home = trimmed.slice(0, trimmed.length - suffixLength).replace(/[\\/]+$/, '')
  return home && home !== '/' && !/^[A-Za-z]:$/.test(home) ? home : null
}

/** Merge pinned home env vars while stripping case-variant duplicates on Windows. */
export function mergePinnedHomeEnv(
  baseEnv: Record<string, string>,
  pins: Record<string, string>,
  platform: NodeJS.Platform
): Record<string, string> {
  const pinNames = Object.keys(pins)
  if (pinNames.length === 0) {
    return baseEnv
  }
  const isWin = platform === 'win32'
  const filtered = Object.fromEntries(
    Object.entries(baseEnv).filter(
      ([key]) =>
        !pinNames.some((name) => (isWin ? key.toLowerCase() === name.toLowerCase() : key === name))
    )
  )
  return { ...filtered, ...pins }
}
