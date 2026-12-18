/**
 * The Bots section's custom folders ("分组"): this device's own way of sorting bots into sections,
 * like a contact list's groups. Saved in the persisted UI state beside the Bot options, never on the
 * bots themselves, so hosts, phones and connectors keep seeing the flat list.
 *
 * Keys are `botSidebarEntryKey` values (`hostId/id`), for bots and group rooms alike. A key in no
 * folder lives in the Ungrouped folder, which always exists while any custom folder does.
 */

export const BOT_SIDEBAR_UNGROUPED_FOLDER_ID = 'ungrouped'
/** Row ids for folder headers in the Bots list; entry keys always hold a `/`, these never do. */
export const BOT_SIDEBAR_FOLDER_ROW_PREFIX = 'bot-folder:'

const MAX_FOLDERS = 200
const MAX_NAME_LENGTH = 80
const MAX_KEYS = 5000

export type BotSidebarFolder = {
  id: string
  /** Empty for the Ungrouped folder, whose name is localized when drawn. */
  name: string
  collapsed: boolean
  /** Manual order of the folder's members; members not listed sort first, in the list's order. */
  keys: string[]
}

/** Folders in display order. Empty means the feature is unused and the list draws as before. */
export type BotSidebarFolders = { folders: BotSidebarFolder[] }

export const DEFAULT_BOT_SIDEBAR_FOLDERS: BotSidebarFolders = { folders: [] }

export function botSidebarFolderRowId(folderId: string): string {
  return `${BOT_SIDEBAR_FOLDER_ROW_PREFIX}${folderId}`
}

export function botSidebarFolderIdOfRow(rowId: string): string | null {
  return rowId.startsWith(BOT_SIDEBAR_FOLDER_ROW_PREFIX)
    ? rowId.slice(BOT_SIDEBAR_FOLDER_ROW_PREFIX.length)
    : null
}

export function hasCustomBotSidebarFolders(state: BotSidebarFolders): boolean {
  return state.folders.some((folder) => folder.id !== BOT_SIDEBAR_UNGROUPED_FOLDER_ID)
}

/** Reads a saved value defensively: wrong shapes drop, duplicate ids and keys keep their first. */
export function normalizeBotSidebarFolders(value: unknown): BotSidebarFolders {
  const raw: readonly unknown[] =
    isRecord(value) && Array.isArray(value.folders) ? value.folders : []
  const seenIds = new Set<string>()
  const seenKeys = new Set<string>()
  const folders: BotSidebarFolder[] = []
  for (const item of raw) {
    if (folders.length >= MAX_FOLDERS || !isRecord(item)) {
      continue
    }
    const record = item
    const id = typeof record.id === 'string' ? record.id.trim() : ''
    if (!id || id.includes('/') || seenIds.has(id)) {
      continue
    }
    seenIds.add(id)
    const keys: string[] = []
    for (const key of Array.isArray(record.keys) ? record.keys : []) {
      if (
        typeof key === 'string' &&
        key.length > 0 &&
        !seenKeys.has(key) &&
        seenKeys.size < MAX_KEYS
      ) {
        seenKeys.add(key)
        keys.push(key)
      }
    }
    folders.push({
      id,
      name:
        id === BOT_SIDEBAR_UNGROUPED_FOLDER_ID
          ? ''
          : (typeof record.name === 'string' ? record.name : '').trim().slice(0, MAX_NAME_LENGTH),
      collapsed: record.collapsed === true,
      keys
    })
  }
  const state = { folders }
  if (!hasCustomBotSidebarFolders(state)) {
    return DEFAULT_BOT_SIDEBAR_FOLDERS
  }
  return withUngrouped(state)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function withUngrouped(state: BotSidebarFolders): BotSidebarFolders {
  if (state.folders.some((folder) => folder.id === BOT_SIDEBAR_UNGROUPED_FOLDER_ID)) {
    return state
  }
  return {
    folders: [
      { id: BOT_SIDEBAR_UNGROUPED_FOLDER_ID, name: '', collapsed: false, keys: [] },
      ...state.folders
    ]
  }
}

function cleanName(name: string): string {
  return name.trim().slice(0, MAX_NAME_LENGTH)
}

export function createBotSidebarFolder(
  state: BotSidebarFolders,
  id: string,
  name: string
): BotSidebarFolders {
  if (
    !id ||
    id.includes('/') ||
    id === BOT_SIDEBAR_UNGROUPED_FOLDER_ID ||
    state.folders.some((folder) => folder.id === id) ||
    state.folders.length >= MAX_FOLDERS
  ) {
    return state
  }
  const base = withUngrouped(state)
  return {
    folders: [...base.folders, { id, name: cleanName(name), collapsed: false, keys: [] }]
  }
}

export function renameBotSidebarFolder(
  state: BotSidebarFolders,
  id: string,
  name: string
): BotSidebarFolders {
  const next = cleanName(name)
  if (id === BOT_SIDEBAR_UNGROUPED_FOLDER_ID || !next) {
    return state
  }
  return mapFolder(state, id, (folder) =>
    folder.name === next ? folder : { ...folder, name: next }
  )
}

/** Deleting a folder never deletes a bot: its members go back to Ungrouped, after the ones already there. */
export function deleteBotSidebarFolder(state: BotSidebarFolders, id: string): BotSidebarFolders {
  const removed = state.folders.find((folder) => folder.id === id)
  if (!removed || id === BOT_SIDEBAR_UNGROUPED_FOLDER_ID) {
    return state
  }
  const folders = state.folders
    .filter((folder) => folder.id !== id)
    .map((folder) =>
      folder.id === BOT_SIDEBAR_UNGROUPED_FOLDER_ID
        ? { ...folder, keys: [...folder.keys, ...removed.keys] }
        : folder
    )
  const next = { folders }
  // The last custom folder gone, the list draws flat again, exactly as before folders.
  return hasCustomBotSidebarFolders(next) ? next : DEFAULT_BOT_SIDEBAR_FOLDERS
}

export function setBotSidebarFolderCollapsed(
  state: BotSidebarFolders,
  id: string,
  collapsed: boolean
): BotSidebarFolders {
  return mapFolder(state, id, (folder) =>
    folder.collapsed === collapsed ? folder : { ...folder, collapsed }
  )
}

/** Every folder folded, or every folder open, at once. */
export function setAllBotSidebarFoldersCollapsed(
  state: BotSidebarFolders,
  collapsed: boolean
): BotSidebarFolders {
  if (state.folders.every((folder) => folder.collapsed === collapsed)) {
    return state
  }
  return {
    folders: state.folders.map((folder) =>
      folder.collapsed === collapsed ? folder : { ...folder, collapsed }
    )
  }
}

/** The folder a key is listed in, else Ungrouped. */
export function botSidebarFolderIdOf(state: BotSidebarFolders, key: string): string {
  return (
    state.folders.find((folder) => folder.keys.includes(key))?.id ?? BOT_SIDEBAR_UNGROUPED_FOLDER_ID
  )
}

/**
 * Whether a state keeps every folder assignment when it is loaded again. Loading keeps at most
 * MAX_KEYS keys, so a change past that is refused rather than saved and cut on the next start.
 */
export function botSidebarFolderKeysFit(state: BotSidebarFolders): boolean {
  return state.folders.reduce((total, folder) => total + folder.keys.length, 0) <= MAX_KEYS
}

/** Moves a bot to the end of another folder; the same folder leaves it where it is. */
export function moveBotToSidebarFolder(
  state: BotSidebarFolders,
  key: string,
  folderId: string
): BotSidebarFolders {
  if (!state.folders.some((folder) => folder.id === folderId)) {
    return state
  }
  const current = state.folders.find((folder) => folder.keys.includes(key))
  if (current?.id === folderId) {
    return state
  }
  return {
    folders: state.folders.map((folder) => {
      if (folder.id === folderId) {
        return { ...folder, keys: [...folder.keys, key] }
      }
      return folder.keys.includes(key)
        ? { ...folder, keys: folder.keys.filter((candidate) => candidate !== key) }
        : folder
    })
  }
}

/** Opens a key's folder, for a search result or a reveal that must show its row. */
export function expandBotSidebarFolderOf(state: BotSidebarFolders, key: string): BotSidebarFolders {
  if (!hasCustomBotSidebarFolders(state)) {
    return state
  }
  return setBotSidebarFolderCollapsed(state, botSidebarFolderIdOf(state, key), false)
}

export type BotSidebarFolderSection<E> = { folder: BotSidebarFolder; entries: E[] }

/**
 * Splits the list's entries (already sorted and filtered by the Bot options) into folders, in folder
 * order. In Manual order a folder lists its saved members first-unknown-on-top, as new bots go on top
 * of the flat list; other orders keep the list's own ranking inside each folder.
 */
export function sectionBotSidebarEntries<E extends { id: string }>(
  state: BotSidebarFolders,
  entries: readonly E[],
  manual: boolean
): BotSidebarFolderSection<E>[] {
  const folderByKey = new Map<string, string>()
  const rankByKey = new Map<string, number>()
  for (const folder of state.folders) {
    folder.keys.forEach((key, index) => {
      folderByKey.set(key, folder.id)
      rankByKey.set(key, index)
    })
  }
  const byFolder = new Map<string, { entry: E; at: number }[]>()
  entries.forEach((entry, at) => {
    const folderId = folderByKey.get(entry.id) ?? BOT_SIDEBAR_UNGROUPED_FOLDER_ID
    const list = byFolder.get(folderId) ?? []
    list.push({ entry, at })
    byFolder.set(folderId, list)
  })
  return state.folders.map((folder) => {
    const members = byFolder.get(folder.id) ?? []
    if (manual) {
      members.sort(
        (a, b) =>
          (rankByKey.get(a.entry.id) ?? -1) - (rankByKey.get(b.entry.id) ?? -1) || a.at - b.at
      )
    }
    return { folder, entries: members.map(({ entry }) => entry) }
  })
}

/**
 * The saved folders after a drag in the flat row list (folder headers and the entries shown under
 * them). A moved header reorders whole folders and moves no bot; a moved entry lands in the folder
 * whose header is above it. Members not shown (in a folded folder or hidden by a filter) keep their
 * folder and stay after the shown ones.
 */
export function applyBotSidebarFolderDrop(
  state: BotSidebarFolders,
  previousRowIds: readonly string[],
  nextRowIds: readonly string[],
  draggedRowId?: string
): BotSidebarFolders {
  const headerIds = (ids: readonly string[]): string[] =>
    ids.flatMap((id) => {
      const folderId = botSidebarFolderIdOfRow(id)
      return folderId !== null ? [folderId] : []
    })
  const before = headerIds(previousRowIds)
  const after = headerIds(nextRowIds)
  // A dragged header never moves a bot, even when it lands where the folder order stays the same.
  const headerDragged = draggedRowId !== undefined && botSidebarFolderIdOfRow(draggedRowId) !== null
  if (headerDragged && before.join('\n') === after.join('\n')) {
    return state
  }
  if (headerDragged || before.join('\n') !== after.join('\n')) {
    const byId = new Map(state.folders.map((folder) => [folder.id, folder]))
    const listed = after.flatMap((id) => byId.get(id) ?? [])
    const listedIds = new Set(listed.map((folder) => folder.id))
    return { folders: [...listed, ...state.folders.filter((folder) => !listedIds.has(folder.id))] }
  }
  const shownByFolder = new Map<string, string[]>()
  const shown = new Set<string>()
  let currentFolderId = after[0] ?? BOT_SIDEBAR_UNGROUPED_FOLDER_ID
  for (const id of nextRowIds) {
    const folderId = botSidebarFolderIdOfRow(id)
    if (folderId !== null) {
      currentFolderId = folderId
      continue
    }
    shown.add(id)
    const list = shownByFolder.get(currentFolderId) ?? []
    list.push(id)
    shownByFolder.set(currentFolderId, list)
  }
  return {
    folders: state.folders.map((folder) => ({
      ...folder,
      keys: [
        ...(shownByFolder.get(folder.id) ?? []),
        ...folder.keys.filter((key) => !shown.has(key))
      ]
    }))
  }
}

function mapFolder(
  state: BotSidebarFolders,
  id: string,
  update: (folder: BotSidebarFolder) => BotSidebarFolder
): BotSidebarFolders {
  let changed = false
  const folders = state.folders.map((folder) => {
    if (folder.id !== id) {
      return folder
    }
    const next = update(folder)
    changed ||= next !== folder
    return next
  })
  return changed ? { folders } : state
}
