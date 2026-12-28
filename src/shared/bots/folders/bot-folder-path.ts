type Folder = { id: string; keys: readonly string[] }

export const botFolderKey = (id: string): string => `folder:${id}`

export function indexBotFolders<T extends Folder>(folders: readonly T[]) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const byKey = new Map(
    folders.flatMap((folder) => folder.keys.map((key) => [key, folder] as const))
  )
  const roots = folders.filter((folder) => !byKey.has(botFolderKey(folder.id)))
  return { byId, byKey, roots }
}

export function botFolderPath<T extends { id: string }>(
  byKey: ReadonlyMap<string, T>,
  key: string
): T[] {
  const path: T[] = []
  const seen = new Set<string>()
  let folder = byKey.get(key)
  while (folder && !seen.has(folder.id)) {
    path.push(folder)
    seen.add(folder.id)
    folder = byKey.get(botFolderKey(folder.id))
  }
  return path
}
