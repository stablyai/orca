import { persistedUIValuesEqual } from '../collections/persisted-ui-equality'
import {
  normalizeBotSidebarFolders,
  withBotSidebarEntryFolder,
  withBotSidebarFolderCollapsed,
  withNewBotSidebarFolder,
  withRenamedBotSidebarFolder,
  withoutBotSidebarFolder,
  type BotSidebarFolders
} from './bot-sidebar-folders'

/** Apply the edits that turn `base` into `next` onto `current`, so a stale snapshot cannot drop another window's change. */
export function rebaseBotSidebarFolders(
  current: BotSidebarFolders,
  base: BotSidebarFolders,
  next: BotSidebarFolders
): BotSidebarFolders {
  const onto = normalizeBotSidebarFolders(current)
  const from = normalizeBotSidebarFolders(base)
  const edited = normalizeBotSidebarFolders(next)
  if (persistedUIValuesEqual(onto, from)) {
    return edited
  }
  if (persistedUIValuesEqual(onto, edited)) {
    return onto
  }
  const fromById = new Map(from.folders.map((folder) => [folder.id, folder]))
  const nextById = new Map(edited.folders.map((folder) => [folder.id, folder]))
  const nextIds = new Set(nextById.keys())
  let result = onto
  for (const folder of from.folders) {
    if (!nextIds.has(folder.id)) {
      result = withoutBotSidebarFolder(result, folder.id)
    }
  }
  for (const folder of result.folders) {
    const before = fromById.get(folder.id)
    const after = nextById.get(folder.id)
    if (!before || !after) {
      continue
    }
    if (before.name !== after.name) {
      result = withRenamedBotSidebarFolder(result, folder.id, after.name)
    }
    if (before.collapsed !== after.collapsed) {
      result = withBotSidebarFolderCollapsed(result, folder.id, after.collapsed)
    }
  }
  const added = edited.folders.filter((folder) => !fromById.has(folder.id))
  for (let index = added.length - 1; index >= 0; index -= 1) {
    result = withNewBotSidebarFolder(result, added[index]!)
  }
  const deletedFolderIds = new Set(
    from.folders.flatMap((folder) => (nextIds.has(folder.id) ? [] : [folder.id]))
  )
  const entryIds = new Set([...Object.keys(from.membership), ...Object.keys(edited.membership)])
  for (const entryId of entryIds) {
    const before = from.membership[entryId] ?? null
    const after = edited.membership[entryId] ?? null
    if (before === after) {
      continue
    }
    // A deleted folder drops its old members. That is not a move to No folder.
    if (after === null && before !== null && deletedFolderIds.has(before)) {
      continue
    }
    result = withBotSidebarEntryFolder(result, entryId, after)
  }
  return result
}

export function botSidebarFoldersFromUpdate(
  current: unknown,
  updates: { botSidebarFolders?: BotSidebarFolders; botSidebarFoldersBase?: BotSidebarFolders }
): BotSidebarFolders | undefined {
  if (updates.botSidebarFolders === undefined) {
    return undefined
  }
  return rebaseBotSidebarFolders(
    normalizeBotSidebarFolders(current),
    normalizeBotSidebarFolders(updates.botSidebarFoldersBase ?? current),
    updates.botSidebarFolders
  )
}

export function withoutBotSidebarFoldersBase<T extends { botSidebarFoldersBase?: unknown }>(
  updates: T
): Omit<T, 'botSidebarFoldersBase'> {
  const { botSidebarFoldersBase: _base, ...rest } = updates
  void _base
  return rest
}
