type Folder = { id: string; name: string; folded: boolean; keys: string[] }
export type BotFolderMirror = { folders: Folder[] }

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256
}

export function normalizeBotFolderMirror(raw: unknown): BotFolderMirror {
  const folders: Folder[] = []
  if (!raw || typeof raw !== 'object' || !('folders' in raw) || !Array.isArray(raw.folders)) {
    return { folders }
  }
  const ids = new Set<string>()
  const claimed = new Set<string>()
  for (const folder of raw.folders) {
    if (folders.length >= 100) {
      break
    }
    if (!folder || typeof folder !== 'object') {
      continue
    }
    const { id, name, folded, keys } = folder
    if (!validId(id) || ids.has(id) || typeof name !== 'string' || !name.trim()) {
      continue
    }
    ids.add(id)
    const members: string[] = []
    for (const key of Array.isArray(keys) ? keys : []) {
      if (claimed.size >= 2000) {
        break
      }
      if (validId(key) && !claimed.has(key)) {
        claimed.add(key)
        members.push(key)
      }
    }
    folders.push({
      id,
      name: Array.from(name.trim().slice(0, 200)).slice(0, 100).join(''),
      folded: folded === true,
      keys: members
    })
  }
  return { folders }
}

export function botFolderMirrorOf(layout: {
  folders: readonly (Omit<Folder, 'keys'> & { keys: readonly string[] })[]
}): BotFolderMirror {
  return normalizeBotFolderMirror(layout)
}

export function arrangeByFolders<T>(
  rows: readonly T[],
  mirror: BotFolderMirror | undefined,
  keyOf: (row: T) => string | null
): { loose: T[]; folders: (Omit<Folder, 'keys'> & { rows: T[] })[] } {
  const loose: T[] = []
  const destinations = new Map<string, T[]>()
  const folders = (mirror?.folders ?? []).map(({ keys, ...folder }) => {
    const members: T[] = []
    for (const key of keys) {
      destinations.set(key, members)
    }
    return { ...folder, rows: members }
  })
  for (const row of rows) {
    const key = keyOf(row)
    const bucket = key === null ? loose : (destinations.get(key) ?? loose)
    bucket.push(row)
  }
  return { loose, folders: folders.filter((folder) => folder.rows.length > 0) }
}
