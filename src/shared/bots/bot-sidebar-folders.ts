/** A titled section of the Bots list. Visual only and this client's own: the bots don't change. */
export type BotSidebarFolder = {
  id: string
  name: string
  collapsed: boolean
  /** Host-qualified bot entry keys; a bot is in at most one folder. */
  botKeys: string[]
}

export function normalizeBotSidebarFolders(value: unknown): BotSidebarFolder[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seenIds = new Set<string>()
  const filed = new Set<string>()
  return value.flatMap((raw: Partial<BotSidebarFolder> | null) => {
    const name = typeof raw?.name === 'string' ? raw.name.trim() : ''
    if (!raw || typeof raw.id !== 'string' || !name || seenIds.has(raw.id)) {
      return []
    }
    seenIds.add(raw.id)
    const botKeys = (Array.isArray(raw.botKeys) ? raw.botKeys : []).filter((key) => {
      if (typeof key !== 'string' || filed.has(key)) {
        return false
      }
      filed.add(key)
      return true
    })
    return [{ id: raw.id, name, collapsed: raw.collapsed === true, botKeys }]
  })
}

export function updateBotSidebarFolder(
  folders: readonly BotSidebarFolder[],
  folderId: string,
  patch: Partial<Pick<BotSidebarFolder, 'name' | 'collapsed'>>
): BotSidebarFolder[] {
  return folders.map((folder) => (folder.id === folderId ? { ...folder, ...patch } : folder))
}

/** Takes the bot out of any folder, then files it in `folderId`; null leaves it unfiled. */
export function moveBotToSidebarFolder(
  folders: readonly BotSidebarFolder[],
  botKey: string,
  folderId: string | null
): BotSidebarFolder[] {
  return folders.map((folder) => {
    const rest = folder.botKeys.filter((key) => key !== botKey)
    return { ...folder, botKeys: folder.id === folderId ? [...rest, botKey] : rest }
  })
}

export type BotSidebarFolderRow<E> =
  | { kind: 'folder'; id: string; folder: BotSidebarFolder; count: number }
  | { kind: 'entry'; id: string; entry: E; folderId: string | null; indexInFolder: number }

/** Unfiled entries first, then each folder's header and its bots, all keeping `entries`' order.
 *  Unfiled lead because they have no header of their own to end the folder above them. */
export function arrangeBotSidebarFolderRows<E extends { id: string }>(
  entries: readonly E[],
  folders: readonly BotSidebarFolder[]
): BotSidebarFolderRow<E>[] {
  const folderIdByKey = new Map(
    folders.flatMap((folder) => folder.botKeys.map((key) => [key, folder.id] as const))
  )
  const members = new Map<string | null, E[]>()
  for (const entry of entries) {
    const folderId = folderIdByKey.get(entry.id) ?? null
    const list = members.get(folderId)
    if (list) {
      list.push(entry)
    } else {
      members.set(folderId, [entry])
    }
  }
  const entryRows = (folderId: string | null): BotSidebarFolderRow<E>[] =>
    (members.get(folderId) ?? []).map((entry, indexInFolder) => ({
      kind: 'entry',
      id: entry.id,
      entry,
      folderId,
      indexInFolder
    }))
  return [
    ...entryRows(null),
    ...folders.flatMap((folder): BotSidebarFolderRow<E>[] => [
      {
        kind: 'folder',
        id: `folder:${folder.id}`,
        folder,
        count: members.get(folder.id)?.length ?? 0
      },
      ...(folder.collapsed ? [] : entryRows(folder.id))
    ])
  ]
}
