import type {
  BotSidebarFolder,
  BotSidebarFolderPlacements,
  BotSidebarFolders
} from './bot-sidebar-folders'
import {
  getBotSidebarFolderPlacement,
  groupBotSidebarFolders,
  indexBotSidebarFolders
} from './bot-sidebar-folders'
import type { BotSidebarGroupParents } from './bot-sidebar-group-parents'

type TreeEntry = { kind: 'bot' | 'group'; id: string }

export type BotSidebarFolderRow = {
  kind: 'folder'
  id: string
  folder: BotSidebarFolder
  depth: number
  expanded: boolean
  hasChildren: boolean
}

export type BotSidebarEntryRow<Entry extends TreeEntry> = {
  kind: 'entry'
  id: string
  entry: Entry
  depth: number
  parentId: string | null
  bucketIndex: number
  expanded?: boolean
}

export type BotSidebarTreeRow<Entry extends TreeEntry> =
  | BotSidebarFolderRow
  | BotSidebarEntryRow<Entry>
  | {
      kind: 'member'
      id: string
      entry: Entry
      depth: number
      parentId: string
    }

type Child<Entry extends TreeEntry> =
  | { kind: 'folder'; folder: BotSidebarFolder }
  | { kind: 'entry'; entry: Entry }
  | { kind: 'member'; entry: Entry }

export function getBotSidebarGroupEndIndices<Entry extends TreeEntry>(
  rows: readonly BotSidebarTreeRow<Entry>[]
): ReadonlyMap<string, number> {
  const ends = new Map<string, number>()
  const open: { id: string; depth: number }[] = []
  for (const [index, row] of rows.entries()) {
    for (let group = open.at(-1); group && group.depth >= row.depth; group = open.at(-1)) {
      ends.set(group.id, index - 1)
      open.pop()
    }
    if (row.kind === 'entry' && row.expanded) {
      open.push(row)
    }
  }
  for (const { id } of open) {
    ends.set(id, rows.length - 1)
  }
  return ends
}

export function botSidebarFolderRowId(folderId: string): string {
  return `bot-folder-row:${folderId}`
}

export function getBotSidebarMemberships(
  memberKeysByGroup: ReadonlyMap<string, readonly string[]>
): Map<string, string[]> {
  const groupsByMember = new Map<string, string[]>()
  // A bot's full card has a stable home under multiple memberships; the other rooms link to it.
  for (const groupId of [...memberKeysByGroup.keys()].sort()) {
    for (const memberId of new Set(memberKeysByGroup.get(groupId))) {
      const parents = groupsByMember.get(memberId) ?? []
      parents.push(groupId)
      groupsByMember.set(memberId, parents)
    }
  }
  return groupsByMember
}

/** Projects both navigation folders and group rooms into the virtual sidebar. */
export function buildBotSidebarFolderRows<Entry extends TreeEntry>({
  entries,
  folders,
  folderPlacements,
  groupParents = {},
  groupsByMember = new Map(),
  isExpanded,
  isGroupExpanded = () => true
}: {
  entries: readonly Entry[]
  folders: BotSidebarFolders
  folderPlacements: BotSidebarFolderPlacements
  groupParents?: BotSidebarGroupParents
  groupsByMember?: ReadonlyMap<string, readonly string[]>
  isExpanded: (folderId: string) => boolean
  isGroupExpanded?: (groupId: string) => boolean
}): BotSidebarTreeRow<Entry>[] {
  const foldersById = indexBotSidebarFolders(folders)
  const groupIds = new Set(entries.filter((entry) => entry.kind === 'group').map(({ id }) => id))
  const children = new Map<string | null, Child<Entry>[]>()
  const add = (parentId: string | null, child: Child<Entry>): void => {
    const list = children.get(parentId) ?? []
    list.push(child)
    children.set(parentId, list)
  }
  for (const [parentId, nested] of groupBotSidebarFolders(folders)) {
    for (const folder of nested) {
      add(parentId === null ? null : botSidebarFolderRowId(parentId), { kind: 'folder', folder })
    }
  }
  for (const entry of entries) {
    if (entry.kind === 'group') {
      const placement = getBotSidebarFolderPlacement(folderPlacements[entry.id], foldersById)
      const groupParent = groupParents[entry.id]
      const parentId =
        placement !== undefined
          ? placement === null
            ? null
            : botSidebarFolderRowId(placement)
          : groupIds.has(groupParent)
            ? groupParent
            : null
      add(parentId, { kind: 'entry', entry })
      continue
    }
    const placement = getBotSidebarFolderPlacement(folderPlacements[entry.id], foldersById)
    const memberOf = (groupsByMember.get(entry.id) ?? []).filter((id) => groupIds.has(id))
    let parentId: string | null = memberOf[0] ?? null
    if (placement !== undefined) {
      parentId = placement === null ? null : botSidebarFolderRowId(placement)
    }
    add(parentId, { kind: 'entry', entry })
    for (const groupId of memberOf) {
      if (groupId !== parentId) {
        add(groupId, { kind: 'member', entry })
      }
    }
  }

  const rows: BotSidebarTreeRow<Entry>[] = []
  const levels: { parentId: string | null; depth: number; next: number; bucketIndex: number }[] = []
  const enter = (parentId: string | null, depth: number): void => {
    levels.push({ parentId, depth, next: 0, bucketIndex: 0 })
  }
  enter(null, 0)
  for (let level = levels.at(-1); level; level = levels.at(-1)) {
    const { parentId, depth } = level
    const child = children.get(parentId)?.[level.next++]
    if (!child) {
      levels.pop()
      continue
    }
    if (child.kind === 'folder') {
      const id = botSidebarFolderRowId(child.folder.id)
      const expanded = isExpanded(child.folder.id)
      rows.push({ ...child, id, depth, expanded, hasChildren: children.has(id) })
      if (expanded) {
        enter(id, depth + 1)
      }
      continue
    }
    const { entry } = child
    if (child.kind === 'member') {
      rows.push({
        ...child,
        id: JSON.stringify([parentId, entry.id]),
        depth,
        parentId: parentId!
      })
      continue
    }
    const expanded =
      entry.kind === 'group' && children.has(entry.id) ? isGroupExpanded(entry.id) : undefined
    rows.push({
      kind: 'entry',
      id: entry.id,
      entry,
      parentId,
      depth,
      bucketIndex: level.bucketIndex++,
      expanded
    })
    if (expanded) {
      enter(entry.id, depth + 1)
    }
  }
  return rows
}
