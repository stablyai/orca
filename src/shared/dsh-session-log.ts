import { getRuntimePathBasename } from './file-access/cross-platform-path'

function runtimePathDirname(value: string): string {
  const trimmed = value.replace(/[\\/]+$/, '')
  const sep = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return sep <= 0 ? '' : trimmed.slice(0, sep)
}

/** Highest DSH session-log format generation Orca decodes; newer versions report unsupported. */
export const DSH_MAX_SUPPORTED_SESSION_FORMAT_VERSION = 4

const DSH_SESSION_FILE_PATTERN = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/i

export type DshSessionFileDescriptor = {
  version: number
  compressed: boolean
}

export function parseDshSessionFileName(fileName: string): DshSessionFileDescriptor | null {
  const match = DSH_SESSION_FILE_PATTERN.exec(fileName)
  if (!match) {
    return null
  }
  const version = match[1] === undefined ? 0 : Number.parseInt(match[1], 10)
  if (!Number.isSafeInteger(version) || version < 0) {
    return null
  }
  return { version, compressed: match[2] !== undefined }
}

export function isDshSessionLogPath(filePath: string): boolean {
  return parseDshSessionFileName(getRuntimePathBasename(filePath)) !== null
}

/** Extracts the session id segment from `<dshHome>/sessions/<cwd-slug>/<session-id>/session*.jsonl*`. */
export function dshSessionIdFromFilePath(filePath: string): string {
  return getRuntimePathBasename(runtimePathDirname(filePath))
}

/** Extracts `<dshHome>` from `<dshHome>/sessions/<cwd-slug>/<session-id>/session*.jsonl*`. */
export function dshHomeFromSessionFilePath(filePath: string | null | undefined): string | null {
  if (!filePath?.trim()) {
    return null
  }
  const sessionDir = runtimePathDirname(filePath.trim())
  const cwdDir = runtimePathDirname(sessionDir)
  const sessionsDir = runtimePathDirname(cwdDir)
  if (getRuntimePathBasename(sessionsDir).toLowerCase() !== 'sessions') {
    return null
  }
  const home = runtimePathDirname(sessionsDir)
  return home && home !== sessionsDir ? home : null
}

/** Picks the highest canonical generation per session directory without falling back past newer unsupported generations. */
export function selectDshCanonicalGenerationFiles<T extends { path: string; mtimeMs: number }>(
  files: readonly T[]
): T[] {
  const bestByDir = new Map<string, { file: T; version: number; compressed: boolean }>()
  for (const file of files) {
    const parsed = parseDshSessionFileName(getRuntimePathBasename(file.path))
    if (!parsed) {
      continue
    }
    const dir = runtimePathDirname(file.path)
    const current = bestByDir.get(dir)
    if (!current || parsed.version > current.version) {
      bestByDir.set(dir, { file, version: parsed.version, compressed: parsed.compressed })
      continue
    }
    if (parsed.version === current.version) {
      // Same generation: prefer newer mtime, breaking ties toward compressed canonical logs.
      if (
        file.mtimeMs > current.file.mtimeMs ||
        (file.mtimeMs === current.file.mtimeMs && parsed.compressed && !current.compressed)
      ) {
        bestByDir.set(dir, { file, version: parsed.version, compressed: parsed.compressed })
      }
    }
  }
  return [...bestByDir.values()].map((entry) => entry.file)
}
