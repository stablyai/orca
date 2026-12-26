type Folder = { id: string; keys: readonly string[] }

export const botFolderKey = (id: string): string => `folder:${id}`
export const isBotFolderKey = (key: string): boolean => key.startsWith('folder:')
export const botFolderId = (key: string): string | undefined =>
  isBotFolderKey(key) ? key.slice('folder:'.length) : undefined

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

export function sanitizeBotFolderMembership<T extends Folder>(folders: readonly T[]) {
  const ids = new Set(folders.map((folder) => folder.id))
  const claimed = new Set<string>()
  const parents = new Map<string, string>()
  const accepted = folders.map((folder) => ({
    ...folder,
    keys: folder.keys.filter((key) => {
      if (claimed.has(key)) {
        return false
      }
      const child = botFolderId(key)
      if (child !== undefined) {
        if (!ids.has(child)) {
          return false
        }
        let ancestor: string | undefined = folder.id
        while (ancestor !== undefined && ancestor !== child) {
          ancestor = parents.get(ancestor)
        }
        if (ancestor !== undefined) {
          return false
        }
        parents.set(child, folder.id)
      }
      claimed.add(key)
      return true
    })
  }))
  return { folders: accepted, claimed }
}
