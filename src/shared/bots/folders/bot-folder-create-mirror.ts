import { folderNameKey } from './bot-folder-name-key'
import { normalizeBotFolderMirror, type BotFolderMirror } from './bot-folder-mirror'

export type NewBotFolder =
  | { ok: true; mirror: BotFolderMirror }
  | { ok: false; reason: 'taken' }

/**
 * The desktop New folder action, on the mirror a phone can see: the folder is
 * first, and each chosen key moves out of whichever folder held it.
 */
export function createBotFolderMirror(
  current: BotFolderMirror | undefined,
  folder: { id: string; name: string; keys: readonly string[] }
): NewBotFolder {
  const layout = normalizeBotFolderMirror(current)
  const name = folder.name.trim()
  const nameKey = folderNameKey(name)
  if (
    !nameKey ||
    layout.folders.some((item) => folderNameKey(item.name) === nameKey) ||
    layout.folders.some((item) => item.id === folder.id)
  ) {
    return { ok: false, reason: 'taken' }
  }
  const moving: string[] = []
  const seen = new Set<string>()
  for (const key of folder.keys) {
    if (!key || seen.has(key)) {
      continue
    }
    seen.add(key)
    moving.push(key)
  }
  const mirror = normalizeBotFolderMirror({
    folders: [
      { id: folder.id, name, folded: false, icon: 'Layers', keys: moving },
      ...layout.folders.map((item) => ({
        ...item,
        keys: item.keys.filter((key) => !seen.has(key))
      }))
    ]
  })
  const created = mirror.folders.find((item) => item.id === folder.id)
  if (!created) {
    return { ok: false, reason: 'taken' }
  }
  return { ok: true, mirror }
}
