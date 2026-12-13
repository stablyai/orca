import { normalizeRuntimePathForComparison } from '../file-access/cross-platform-path'

export const BOT_MAX_MANAGED_FOLDERS = 32

function trimTrailingSeparators(folderPath: string): string {
  const trimmed = folderPath.trim()
  if (!trimmed) {
    return ''
  }
  // Preserve POSIX root `/` and Windows drive roots like `C:\` or `C:/`.
  if (/^[/\\]+$/.test(trimmed)) {
    return trimmed[0] ?? '/'
  }
  if (/^[A-Za-z]:[/\\]+$/.test(trimmed)) {
    return `${trimmed.slice(0, 2)}${trimmed[2]}`
  }
  return trimmed.replace(/[/\\]+$/, '')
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
