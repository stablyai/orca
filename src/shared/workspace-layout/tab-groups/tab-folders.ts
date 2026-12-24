// Folder rules for one tab group (split pane); `tabOrder` stays the display order.

import type { TabFolder } from './tab-types'

export const TAB_FOLDER_NAME_MAX_LENGTH = 100

type FolderedGroup = { tabOrder: string[]; folders?: TabFolder[] }

/** The stored name for `raw`: trimmed and capped; null when nothing is left. */
export function tabFolderName(raw: string): string | null {
  const name = raw.trim().slice(0, TAB_FOLDER_NAME_MAX_LENGTH).trim()
  return name.length > 0 ? name : null
}

export function tabFolderOf(
  group: Pick<FolderedGroup, 'folders'>,
  tabId: string
): TabFolder | undefined {
  return group.folders?.find((folder) => folder.tabIds.includes(tabId))
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

/** Folders with each member id renamed; `folders` itself when no id changes. */
export function renameTabFolderMembers(
  folders: TabFolder[],
  rename: (tabId: string) => string
): TabFolder[] {
  let changed = false
  const renamed = folders.map((folder) => {
    const tabIds = folder.tabIds.map(rename)
    if (sameIds(tabIds, folder.tabIds)) {
      return folder
    }
    changed = true
    return { ...folder, tabIds }
  })
  return changed ? renamed : folders
}

/** Folders with only the members in `tabIds`; undefined when none is left. */
export function keptTabFolders(
  folders: TabFolder[] | undefined,
  tabIds: readonly string[]
): TabFolder[] | undefined {
  if (!folders) {
    return undefined
  }
  const shown = new Set(tabIds)
  const kept = folders.flatMap((folder) => {
    const members = folder.tabIds.filter((tabId) => shown.has(tabId))
    if (members.length === 0) {
      return []
    }
    return [members.length === folder.tabIds.length ? folder : { ...folder, tabIds: members }]
  })
  return kept.length > 0 ? kept : undefined
}

/** A published group showing only `tabIds`: its folders keep only those, and empty ones go. */
export function withShownTabIds<G extends { tabIds: string[]; folders?: TabFolder[] }>(
  group: G,
  tabIds: string[]
): G {
  const next = { ...group, tabIds }
  const folders = keptTabFolders(group.folders, tabIds)
  if (folders) {
    next.folders = folders
  } else {
    delete next.folders
  }
  return next
}

/**
 * Members are unpinned tabs of this group, each in one folder; empty or unnamed folders go. A
 * folder's members sit together in `tabOrder`, gathered at its first member. Returns `group` itself
 * when it holds.
 */
export function normalizeTabFolders<G extends FolderedGroup>(
  group: G,
  isPinned: (tabId: string) => boolean
): G {
  if (group.folders === undefined) {
    return group
  }
  const inOrder = new Set(group.tabOrder)
  const claimed = new Map<string, TabFolder>()
  const seenFolderIds = new Set<string>()
  const kept: TabFolder[] = []
  for (const stored of group.folders) {
    const name = tabFolderName(stored.name)
    if (seenFolderIds.has(stored.id) || name === null) {
      continue
    }
    seenFolderIds.add(stored.id)
    const folder = name === stored.name ? stored : { ...stored, name }
    const members = folder.tabIds.filter((tabId) => {
      if (!inOrder.has(tabId) || claimed.has(tabId) || isPinned(tabId)) {
        return false
      }
      claimed.set(tabId, folder)
      return true
    })
    if (members.length > 0) {
      kept.push(sameIds(members, folder.tabIds) ? folder : { ...folder, tabIds: members })
    }
  }
  const tabOrder: string[] = []
  const emitted = new Set<TabFolder>()
  const membersInOrder = new Map<TabFolder, string[]>()
  for (const tabId of group.tabOrder) {
    const folder = claimed.get(tabId)
    if (folder) {
      const members = membersInOrder.get(folder)
      if (members) {
        members.push(tabId)
      } else {
        membersInOrder.set(folder, [tabId])
      }
    }
  }
  for (const tabId of group.tabOrder) {
    const folder = claimed.get(tabId)
    if (!folder) {
      tabOrder.push(tabId)
    } else if (!emitted.has(folder)) {
      emitted.add(folder)
      tabOrder.push(...membersInOrder.get(folder)!)
    }
  }
  const folders = kept.map((folder) => {
    const ordered = membersInOrder.get(claimed.get(folder.tabIds[0]!)!)!
    return sameIds(ordered, folder.tabIds) ? folder : { ...folder, tabIds: ordered }
  })
  const foldersChanged =
    folders.length !== group.folders.length ||
    folders.some((folder, index) => folder !== group.folders![index])
  const orderChanged = !sameIds(tabOrder, group.tabOrder)
  if (!foldersChanged && !orderChanged) {
    return group
  }
  const next = { ...group, tabOrder: orderChanged ? tabOrder : group.tabOrder }
  if (folders.length > 0) {
    next.folders = folders
  } else {
    delete next.folders
  }
  return next
}

/**
 * Membership of a tab dragged within the strip follows where it lands: between two members of one
 * folder it joins that folder; a member dropped away from the rest of its folder leaves it.
 */
export function withMovedTabFolderMembership<G extends FolderedGroup>(
  group: G,
  tabId: string,
  previousFolderId: string | undefined
): G {
  const index = group.tabOrder.indexOf(tabId)
  if (index === -1) {
    return group
  }
  const folderOf = (id: string | undefined): TabFolder | undefined =>
    id === undefined ? undefined : group.folders?.find((folder) => folder.tabIds.includes(id))
  const left = folderOf(group.tabOrder[index - 1])
  const right = folderOf(group.tabOrder[index + 1])
  const current = folderOf(tabId)
  let target: TabFolder | undefined = current
  if (left && left === right && left !== current) {
    target = left
  } else if (current && current.id === previousFolderId) {
    const others = current.tabIds.filter((id) => id !== tabId)
    const besideOther = left === current || right === current
    target = others.length > 0 && !besideOther ? undefined : current
  }
  if (target === current) {
    return group
  }
  return setTabFolderMembers(group, [tabId], target?.id ?? null)
}

/** A tab dropped in a folder the window showed (null: none). One the group no longer holds changes
 *  nothing: the tab keeps the folder it is in. Its place in `tabOrder` is kept; normalizing gathers the folder around it. */
export function withDroppedTabFolderMembership<G extends FolderedGroup>(
  group: G,
  tabId: string,
  folderId: string | null
): G {
  const gone = folderId !== null && !group.folders?.some((folder) => folder.id === folderId)
  if (gone || (tabFolderOf(group, tabId)?.id ?? null) === folderId) {
    return group
  }
  return setTabFolderMembers(group, [tabId], folderId)
}

/** `tabIds` move out of their folders and into `folderId` (null: none), with no reordering. */
export function setTabFolderMembers<G extends FolderedGroup>(
  group: G,
  tabIds: readonly string[],
  folderId: string | null
): G {
  const moving = new Set(tabIds)
  const folders = (group.folders ?? []).map((folder) => {
    const rest = folder.tabIds.filter((id) => !moving.has(id))
    return {
      ...folder,
      tabIds: folder.id === folderId ? [...rest, ...tabIds] : rest
    }
  })
  return { ...group, folders }
}
