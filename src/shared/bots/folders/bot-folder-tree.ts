type Folder = { id: string; keys: readonly string[] }

export { botFolderKey, botFolderPath, indexBotFolders } from './bot-folder-path'
export const isBotFolderKey = (key: string): boolean => key.startsWith('folder:')
export const botFolderId = (key: string): string | undefined =>
  isBotFolderKey(key) ? key.slice('folder:'.length) : undefined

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
