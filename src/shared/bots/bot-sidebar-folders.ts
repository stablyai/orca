// Local grouping for the Bots sidebar. A folder is not a bot record, so deleting one only
// forgets the grouping and the bots stay listed at the top level.

export type BotSidebarFolder = {
  id: string
  name: string
  collapsed: boolean
}

export type BotSidebarFolders = {
  folders: BotSidebarFolder[]
  membership: Record<string, string>
}

export const EMPTY_BOT_SIDEBAR_FOLDERS: BotSidebarFolders = {
  folders: [],
  membership: {}
}

const MAX_BOT_SIDEBAR_FOLDERS = 100
const MAX_BOT_SIDEBAR_FOLDER_NAME = 80
const MAX_BOT_SIDEBAR_ENTRY_ID = 300

export type BotSidebarFolderListRow<E extends { id: string }> =
  | { kind: 'folder'; id: string; folder: BotSidebarFolder; memberCount: number }
  | { kind: 'entry'; id: string; entry: E; folderId: string | null }

export function normalizeBotSidebarFolders(value: unknown): BotSidebarFolders {
  if (value === EMPTY_BOT_SIDEBAR_FOLDERS) {
    return EMPTY_BOT_SIDEBAR_FOLDERS
  }
  const record = isRecord(value) ? value : {}
  const folders: BotSidebarFolder[] = []
  const seen = new Set<string>()
  if (Array.isArray(record.folders)) {
    for (const item of record.folders) {
      if (folders.length >= MAX_BOT_SIDEBAR_FOLDERS || !isRecord(item)) {
        continue
      }
      const id = isFolderId(item.id) && !seen.has(item.id) ? item.id : null
      const name = cleanBotSidebarFolderName(item.name)
      if (!id || !name) {
        continue
      }
      seen.add(id)
      folders.push({ id, name, collapsed: item.collapsed === true })
    }
  }
  const membership: Record<string, string> = {}
  if (isRecord(record.membership)) {
    for (const [entryId, folderId] of Object.entries(record.membership)) {
      if (isEntryId(entryId) && typeof folderId === 'string' && seen.has(folderId)) {
        membership[entryId] = folderId
      }
    }
  }
  if (folders.length === 0 && Object.keys(membership).length === 0) {
    return EMPTY_BOT_SIDEBAR_FOLDERS
  }
  return { folders, membership }
}

export function uniqueBotSidebarFolderName(state: BotSidebarFolders, baseName: string): string {
  const base = cleanBotSidebarFolderName(baseName) ?? 'New folder'
  const taken = new Set(state.folders.map((folder) => folder.name))
  if (!taken.has(base)) {
    return base
  }
  for (let index = 2; index < MAX_BOT_SIDEBAR_FOLDERS + 2; index += 1) {
    const candidate = `${base} ${index}`.slice(0, MAX_BOT_SIDEBAR_FOLDER_NAME).trim()
    if (candidate && !taken.has(candidate)) {
      return candidate
    }
  }
  return base
}

/** Adds the folder at the top of the folder list. Returns the same state when it cannot. */
export function withNewBotSidebarFolder(
  state: BotSidebarFolders,
  folder: BotSidebarFolder
): BotSidebarFolders {
  if (state.folders.length >= MAX_BOT_SIDEBAR_FOLDERS) {
    return state
  }
  if (!isFolderId(folder.id) || state.folders.some((item) => item.id === folder.id)) {
    return state
  }
  const name = cleanBotSidebarFolderName(folder.name)
  if (!name) {
    return state
  }
  return {
    folders: [{ id: folder.id, name, collapsed: folder.collapsed === true }, ...state.folders],
    membership: state.membership
  }
}

export function withRenamedBotSidebarFolder(
  state: BotSidebarFolders,
  folderId: string,
  name: string
): BotSidebarFolders {
  const cleaned = cleanBotSidebarFolderName(name)
  if (!cleaned) {
    return state
  }
  const index = state.folders.findIndex((folder) => folder.id === folderId)
  if (index === -1 || state.folders[index]?.name === cleaned) {
    return state
  }
  const folders = state.folders.slice()
  folders[index] = { ...folders[index]!, name: cleaned }
  return { ...state, folders }
}

/** Drops the folder. Members are left out of `membership`, so they list at the top level. */
export function withoutBotSidebarFolder(
  state: BotSidebarFolders,
  folderId: string
): BotSidebarFolders {
  if (!state.folders.some((folder) => folder.id === folderId)) {
    return state
  }
  const membership: Record<string, string> = {}
  for (const [entryId, id] of Object.entries(state.membership)) {
    if (id !== folderId) {
      membership[entryId] = id
    }
  }
  const folders = state.folders.filter((folder) => folder.id !== folderId)
  if (folders.length === 0 && Object.keys(membership).length === 0) {
    return EMPTY_BOT_SIDEBAR_FOLDERS
  }
  return { folders, membership }
}

export function withBotSidebarFolderCollapsed(
  state: BotSidebarFolders,
  folderId: string,
  collapsed: boolean
): BotSidebarFolders {
  const index = state.folders.findIndex((folder) => folder.id === folderId)
  if (index === -1 || state.folders[index]?.collapsed === collapsed) {
    return state
  }
  const folders = state.folders.slice()
  folders[index] = { ...folders[index]!, collapsed }
  return { ...state, folders }
}

/** `folderId` null moves the entry back to the top level. An unknown folder is ignored. */
export function withBotSidebarEntryFolder(
  state: BotSidebarFolders,
  entryId: string,
  folderId: string | null
): BotSidebarFolders {
  if (!isEntryId(entryId)) {
    return state
  }
  if (folderId !== null && !state.folders.some((folder) => folder.id === folderId)) {
    return state
  }
  const current = state.membership[entryId]
  if (folderId === null) {
    if (current === undefined) {
      return state
    }
    const membership = { ...state.membership }
    delete membership[entryId]
    if (state.folders.length === 0 && Object.keys(membership).length === 0) {
      return EMPTY_BOT_SIDEBAR_FOLDERS
    }
    return { ...state, membership }
  }
  if (current === folderId) {
    return state
  }
  return { ...state, membership: { ...state.membership, [entryId]: folderId } }
}

export function folderIdOfBotSidebarEntry(
  state: BotSidebarFolders | undefined,
  entryId: string
): string | null {
  if (!state) {
    return null
  }
  const folderId = state.membership[entryId]
  return folderId && state.folders.some((folder) => folder.id === folderId) ? folderId : null
}

/** A collapsed folder to open so this row can show. A flat sidebar must not change the shared layout. */
export function collapsedBotSidebarFolderToExpand(
  state: BotSidebarFolders | undefined,
  entryId: string,
  rendersFolders: boolean
): string | null {
  if (!rendersFolders) {
    return null
  }
  const folderId = folderIdOfBotSidebarEntry(state, entryId)
  const folder = folderId ? state?.folders.find((item) => item.id === folderId) : undefined
  return folder?.collapsed ? folder.id : null
}

/**
 * Folders, then their members in `entries` order, then entries in no folder.
 * No folders means the entries themselves, in the same order.
 */
export function layoutBotSidebarRows<E extends { id: string }>(
  entries: readonly E[],
  state: BotSidebarFolders
): BotSidebarFolderListRow<E>[] {
  if (state.folders.length === 0) {
    return entries.map((entry) => ({ kind: 'entry', id: entry.id, entry, folderId: null }))
  }
  const folderIds = new Set(state.folders.map((folder) => folder.id))
  const members = new Map<string, E[]>()
  const loose: E[] = []
  for (const entry of entries) {
    const folderId = state.membership[entry.id]
    if (folderId && folderIds.has(folderId)) {
      const list = members.get(folderId)
      if (list) {
        list.push(entry)
      } else {
        members.set(folderId, [entry])
      }
    } else {
      loose.push(entry)
    }
  }
  const rows: BotSidebarFolderListRow<E>[] = []
  for (const folder of state.folders) {
    const group = members.get(folder.id) ?? []
    rows.push({
      kind: 'folder',
      id: `folder:${folder.id}`,
      folder,
      memberCount: group.length
    })
    if (!folder.collapsed) {
      for (const entry of group) {
        rows.push({ kind: 'entry', id: entry.id, entry, folderId: folder.id })
      }
    }
  }
  for (const entry of loose) {
    rows.push({ kind: 'entry', id: entry.id, entry, folderId: null })
  }
  return rows
}

export function cleanBotSidebarFolderName(name: unknown): string | null {
  if (typeof name !== 'string') {
    return null
  }
  const cleaned = stripControlCharacters(name).replace(/\s+/g, ' ').trim()
  if (!cleaned) {
    return null
  }
  return cleaned.length > MAX_BOT_SIDEBAR_FOLDER_NAME
    ? cleaned.slice(0, MAX_BOT_SIDEBAR_FOLDER_NAME).trim() || null
    : cleaned
}

function isFolderId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id)
}

function isEntryId(id: string): boolean {
  return (
    id.length > 0 &&
    id.length <= MAX_BOT_SIDEBAR_ENTRY_ID &&
    id !== '__proto__' &&
    id !== 'constructor' &&
    id !== 'prototype' &&
    !hasControlCharacter(id)
  )
}

function stripControlCharacters(value: string): string {
  let cleaned = ''
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code > 0x1f && code !== 0x7f) {
      cleaned += value.charAt(index)
    }
  }
  return cleaned
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) {
      return true
    }
  }
  return false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
