import {
  getBotSidebarFolderPlacement,
  indexBotSidebarFolders,
  type BotSidebarFolders,
  type BotSidebarFolderPlacements
} from './bot-sidebar-folders'

/** Where a bot's own row sits: the top level, a folder, or its first group chat. */
export type BotSidebarBodyLocation =
  | { kind: 'root' }
  | { kind: 'folder'; name: string }
  | { kind: 'group'; name: string }

/** Mirrors `buildBotSidebarFolderRows`: an explicit placement wins, then the first membership. */
export function getBotSidebarBodyLocation({
  botKey,
  folders,
  placements,
  membershipGroupKeys,
  groupNames
}: {
  botKey: string
  folders: BotSidebarFolders
  placements: BotSidebarFolderPlacements
  /** Sorted the way `getBotSidebarMemberships` orders them. */
  membershipGroupKeys: readonly string[]
  groupNames: ReadonlyMap<string, string>
}): BotSidebarBodyLocation {
  const placement = getBotSidebarFolderPlacement(
    placements[botKey],
    indexBotSidebarFolders(folders)
  )
  if (placement === null) {
    return { kind: 'root' }
  }
  if (typeof placement === 'string') {
    const folder = folders.find((candidate) => candidate.id === placement)
    return folder ? { kind: 'folder', name: folder.name } : { kind: 'root' }
  }
  for (const groupKey of membershipGroupKeys) {
    const name = groupNames.get(groupKey)
    if (name !== undefined) {
      return { kind: 'group', name }
    }
  }
  return { kind: 'root' }
}
