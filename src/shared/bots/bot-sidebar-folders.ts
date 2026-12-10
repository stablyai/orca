// Owner-made Bots sidebar folders (not group chats); bots are keyed `hostId/botId`, as ids repeat across hosts.

import { botNameCollator } from './bot-sidebar-view'

export type BotSidebarFolder = { id: string; name: string }

export type BotSidebarFolderState = {
  folders: BotSidebarFolder[]
  /** Host-qualified bot key → folder id. A key for a gone bot or folder is ignored. */
  placements: Record<string, string>
  /** Top-level rows (folder keys and loose entry ids) as last dragged; unlisted folders lead, unlisted rows follow. */
  topOrder: string[]
  /** Sticky folders: other sorts order only the bots inside folders; the top level keeps `topOrder`. */
  sticky?: true
}

export const EMPTY_BOT_SIDEBAR_FOLDER_STATE: BotSidebarFolderState = {
  folders: [],
  placements: {},
  topOrder: []
}

export const BOT_SIDEBAR_FOLDER_NAME_MAX = 60

/** A folder's `collapsedGroups` fold key and header row id; never a `hostId/id` entry key. */
export function botSidebarFolderKey(folderId: string): string {
  return `bot-folder:${folderId}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Reads stored state, dropping anything malformed, duplicate ids, and placements to unknown folders. */
export function normalizeBotSidebarFolderState(raw: unknown): BotSidebarFolderState {
  if (!isRecord(raw) || !Array.isArray(raw.folders)) {
    return EMPTY_BOT_SIDEBAR_FOLDER_STATE
  }
  const folders: BotSidebarFolder[] = []
  const ids = new Set<string>()
  for (const item of raw.folders) {
    if (
      !isRecord(item) ||
      typeof item.id !== 'string' ||
      !item.id ||
      ids.has(item.id) ||
      typeof item.name !== 'string' ||
      !item.name.trim()
    ) {
      continue
    }
    ids.add(item.id)
    folders.push({
      id: item.id,
      name: item.name.trim().slice(0, BOT_SIDEBAR_FOLDER_NAME_MAX)
    })
  }
  const placements: Record<string, string> = {}
  if (isRecord(raw.placements)) {
    for (const [key, folderId] of Object.entries(raw.placements)) {
      if (typeof folderId === 'string' && ids.has(folderId)) {
        placements[key] = folderId
      }
    }
  }
  const topOrder = Array.isArray(raw.topOrder)
    ? [...new Set(raw.topOrder.filter((id): id is string => typeof id === 'string'))]
    : []
  return {
    folders,
    placements,
    topOrder,
    ...(raw.sticky === true ? { sticky: true } : {})
  }
}

export type BotSidebarFolderNameProblem = 'empty' | 'duplicate'

/** Why a name can't be used, or null. Names compare trimmed and case-insensitively. */
export function botSidebarFolderNameProblem(
  state: BotSidebarFolderState,
  name: string,
  exceptFolderId?: string
): BotSidebarFolderNameProblem | null {
  const trimmed = name.trim()
  if (!trimmed) {
    return 'empty'
  }
  const lower = trimmed.toLocaleLowerCase()
  return state.folders.some(
    (folder) => folder.id !== exceptFolderId && folder.name.toLocaleLowerCase() === lower
  )
    ? 'duplicate'
    : null
}

/** Adds a folder; with no saved place yet it leads the list. Callers check the name first. */
export function createBotSidebarFolder(
  state: BotSidebarFolderState,
  folder: BotSidebarFolder
): BotSidebarFolderState {
  return {
    ...state,
    folders: [...state.folders, { id: folder.id, name: folder.name.trim() }]
  }
}

export function renameBotSidebarFolder(
  state: BotSidebarFolderState,
  folderId: string,
  name: string
): BotSidebarFolderState {
  return {
    ...state,
    folders: state.folders.map((folder) =>
      folder.id === folderId ? { ...folder, name: name.trim() } : folder
    )
  }
}

/** Removes the folder; its bots become loose and, once the top level has an order, go last. No bot is touched. */
export function deleteBotSidebarFolder(
  state: BotSidebarFolderState,
  folderId: string
): BotSidebarFolderState {
  const freed = Object.keys(state.placements).filter((key) => state.placements[key] === folderId)
  const gone = new Set([botSidebarFolderKey(folderId), ...freed])
  const topOrder = state.topOrder.filter((id) => !gone.has(id))
  return {
    ...state,
    folders: state.folders.filter((folder) => folder.id !== folderId),
    topOrder: topOrder.length > 0 ? [...topOrder, ...freed] : topOrder,
    placements: Object.fromEntries(
      Object.entries(state.placements).filter(([, id]) => id !== folderId)
    )
  }
}

/** Puts a bot in a folder, or loose with null. An unknown folder leaves the bot loose. */
export function moveBotToSidebarFolder(
  state: BotSidebarFolderState,
  botKey: string,
  folderId: string | null
): BotSidebarFolderState {
  const { [botKey]: _previous, ...placements } = state.placements
  if (folderId && state.folders.some((folder) => folder.id === folderId)) {
    placements[botKey] = folderId
  }
  return { ...state, placements }
}

/**
 * Orders the top level in Manual: saved rows keep their places; an unsaved loose row follows the one
 * before it in list order (the first, before the first saved one). Unsaved folders lead (an older save: folders first).
 */
export function arrangeBotSidebarTopLevel(
  looseIds: readonly string[],
  folderKeys: readonly string[],
  topOrder: readonly string[]
): string[] {
  const loose = new Set(looseIds)
  const folders = new Set(folderKeys)
  const saved = topOrder.filter((id) => loose.has(id) || folders.has(id))
  const savedSet = new Set(saved)
  // ponytail: O(n²) splice, fine for a sidebar's rows.
  const order = [...folderKeys.filter((key) => !savedSet.has(key)), ...saved]
  const first = looseIds.find((id) => savedSet.has(id))
  looseIds.forEach((id, index) => {
    if (!savedSet.has(id)) {
      // The first row goes before the first saved one, or last with none saved.
      const at =
        index > 0
          ? order.indexOf(looseIds[index - 1]!) + 1
          : first
            ? order.indexOf(first)
            : order.length
      order.splice(at, 0, id)
    }
  })
  return order
}

/**
 * How the top level is ordered. `manual`: the saved mixed order. `list`: the entries come ranked (Agent
 * activity, Recent), so a folder takes its best member's place. `name`: folders by their own names among the bots'.
 * Empty folders go last in the last two; viewing them never changes the saved Manual order.
 */
export type BotSidebarTopLevelSort<Entry> =
  | { kind: 'manual' }
  | (({ kind: 'list' } | { kind: 'name'; nameOf: (entry: Entry) => string }) & {
      /** Every row's id in saved (Manual) order: with sticky folders the top level keeps it. */
      savedIds?: readonly string[]
    })

export type BotSidebarFolderRow<Entry> =
  | {
      kind: 'folder'
      id: string
      folder: BotSidebarFolder
      collapsed: boolean
      /** The folder's listed entries, in list order, shown or not. */
      members: Entry[]
    }
  | { kind: 'entry'; id: string; entry: Entry; folderId: string | null }

/** One top level of folders (with their bots unless folded) and loose rows, in `sort`'s order; groups stay loose. */
export function buildBotSidebarFolderRows<Entry extends { id: string; kind: 'bot' | 'group' }>(
  entries: readonly Entry[],
  state: BotSidebarFolderState,
  isCollapsed: (folderId: string) => boolean,
  /** `entries` come in this sort's order; Manual by default. */
  sort: BotSidebarTopLevelSort<Entry> = { kind: 'manual' }
): BotSidebarFolderRow<Entry>[] {
  if (state.folders.length === 0) {
    return entries.map((entry) => ({
      kind: 'entry',
      id: entry.id,
      entry,
      folderId: null
    }))
  }
  const known = new Set(state.folders.map((folder) => folder.id))
  const members = new Map<string, Entry[]>()
  const loose: Entry[] = []
  for (const entry of entries) {
    const folderId = entry.kind === 'bot' ? state.placements[entry.id] : undefined
    if (folderId && known.has(folderId)) {
      const list = members.get(folderId) ?? []
      list.push(entry)
      members.set(folderId, list)
    } else {
      loose.push(entry)
    }
  }
  const folderById = new Map(
    state.folders.map((folder) => [botSidebarFolderKey(folder.id), folder])
  )
  const entryById = new Map(loose.map((entry) => [entry.id, entry]))
  const folderKeys = state.folders.map((folder) => botSidebarFolderKey(folder.id))
  const order =
    sort.kind === 'manual' || state.sticky
      ? arrangeBotSidebarTopLevel(
          inSavedOrder(
            loose.map(({ id }) => id),
            sort.kind === 'manual' ? undefined : sort.savedIds
          ),
          folderKeys,
          state.topOrder
        )
      : rankBotSidebarTopLevel(entries, loose, state.folders, members, sort)
  const rows: BotSidebarFolderRow<Entry>[] = []
  for (const id of order) {
    const folder = folderById.get(id)
    if (!folder) {
      rows.push({
        kind: 'entry',
        id,
        entry: entryById.get(id)!,
        folderId: null
      })
      continue
    }
    const inside = members.get(folder.id) ?? []
    const collapsed = isCollapsed(folder.id)
    rows.push({ kind: 'folder', id, folder, collapsed, members: inside })
    if (!collapsed) {
      for (const entry of inside) {
        rows.push({ kind: 'entry', id: entry.id, entry, folderId: folder.id })
      }
    }
  }
  return rows
}

/** `ids` in their saved order; ids it doesn't list keep their place after the listed ones. */
function inSavedOrder(ids: readonly string[], savedIds: readonly string[] | undefined): string[] {
  if (!savedIds) {
    return [...ids]
  }
  const at = new Map(savedIds.map((id, index) => [id, index]))
  return [...ids].sort((left, right) => (at.get(left) ?? at.size) - (at.get(right) ?? at.size))
}

/** A sorted top level: each row by its rank in `entries` (a folder by its first member's), or by name. Empty folders last. */
function rankBotSidebarTopLevel<Entry extends { id: string }>(
  entries: readonly Entry[],
  loose: readonly Entry[],
  folders: readonly BotSidebarFolder[],
  members: ReadonlyMap<string, Entry[]>,
  sort: Exclude<BotSidebarTopLevelSort<Entry>, { kind: 'manual' }>
): string[] {
  const indexOf = new Map(entries.map((entry, index) => [entry.id, index]))
  const items = [
    ...loose.map((entry) => ({
      id: entry.id,
      empty: false,
      name: sort.kind === 'name' ? sort.nameOf(entry) : '',
      index: indexOf.get(entry.id)!
    })),
    ...folders.map((folder) => {
      const first = members.get(folder.id)?.[0]
      return {
        id: botSidebarFolderKey(folder.id),
        empty: first === undefined,
        name: folder.name,
        index: first ? indexOf.get(first.id)! : 0
      }
    })
  ]
  return items
    .sort(
      (left, right) =>
        Number(left.empty) - Number(right.empty) ||
        (sort.kind === 'name' ? botNameCollator.compare(left.name, right.name) : 0) ||
        left.index - right.index
    )
    .map(({ id }) => id)
}

/** The folder holding a listed bot, if it is in one that exists. */
export function botSidebarFolderOf(state: BotSidebarFolderState, botKey: string): string | null {
  const folderId = state.placements[botKey]
  return folderId && state.folders.some((folder) => folder.id === folderId) ? folderId : null
}

/** The host-wide saved order after one list's reorder: its rows trade only the places they already hold. */
export function mergeBotSidebarBucketOrder(
  savedIds: readonly string[],
  bucketIds: readonly string[]
): string[] {
  const inBucket = new Set(bucketIds)
  const next = bucketIds.filter((id) => savedIds.includes(id))
  let slot = 0
  return savedIds.map((id) => (inBucket.has(id) ? next[slot++]! : id))
}
