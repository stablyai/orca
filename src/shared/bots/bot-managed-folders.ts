import { normalizeRuntimePathForComparison } from '../file-access/cross-platform-path'

export const BOT_MAX_MANAGED_FOLDERS = 32

function isWindowsSyntaxPath(folderPath: string): boolean {
  return /^[A-Za-z]:[/\\]/.test(folderPath) || folderPath.startsWith('\\\\')
}

function trimTrailingSeparators(folderPath: string): string {
  if (!folderPath || folderPath.trim().length === 0) {
    return ''
  }
  if (isWindowsSyntaxPath(folderPath)) {
    // Preserve Windows drive roots like `C:\` or `C:/`.
    if (/^[A-Za-z]:[/\\]+$/.test(folderPath)) {
      return `${folderPath.slice(0, 2)}${folderPath[2]}`
    }
    return folderPath.replace(/[/\\]+$/, '')
  }
  // Preserve POSIX root `/` as well as literal trailing whitespace or backslashes in directory names.
  if (/^\/+$/.test(folderPath)) {
    return '/'
  }
  return folderPath.replace(/\/+$/, '')
}

/** Trims and deduplicates folder paths while preserving order and enforcing the per-bot cap. */
export function normalizeBotManagedFolders(folders: readonly string[] | undefined): string[] {
  if (!folders || folders.length === 0) {
    return []
  }
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of folders) {
    const cleaned = trimTrailingSeparators(raw)
    if (!cleaned) {
      continue
    }
    const key = normalizeRuntimePathForComparison(cleaned)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    result.push(cleaned)
    if (result.length >= BOT_MAX_MANAGED_FOLDERS) {
      break
    }
  }
  return result
}

export function addBotManagedFolders(
  existing: readonly string[] | undefined,
  additions: readonly string[]
): string[] {
  return normalizeBotManagedFolders([...(existing ?? []), ...additions])
}

export function removeBotManagedFolder(
  existing: readonly string[] | undefined,
  folderPath: string
): string[] {
  const targetKey = normalizeRuntimePathForComparison(trimTrailingSeparators(folderPath))
  return normalizeBotManagedFolders(existing).filter(
    (entry) => normalizeRuntimePathForComparison(entry) !== targetKey
  )
}
