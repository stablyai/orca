// Bot places a notification opens: the push carries only worktree and pane strings.
import { parseWorkspaceKey } from '../workspace/identity/workspace-scope'

const ROOM_PREFIX = 'bot-group-room:'
const ITEM_PREFIX = 'bot-item:'

export type BotItemNotificationTarget = { worktreeId: string; itemUid: string }

function afterPrefix(paneKey: string | null | undefined, prefix: string): string | null {
  return paneKey?.startsWith(prefix) && paneKey.length > prefix.length
    ? paneKey.slice(prefix.length)
    : null
}

export function botGroupRoomPaneKey(groupId: string): string {
  return `${ROOM_PREFIX}${groupId}`
}

export function botGroupIdOfRoomPaneKey(paneKey: string | null | undefined): string | null {
  return afterPrefix(paneKey, ROOM_PREFIX)
}

/** An item's page in the bot's panel, opened over its home. */
export function botItemPaneKey(itemUid: string): string {
  return `${ITEM_PREFIX}${itemUid}`
}

export function botItemUidOfPaneKey(paneKey: string | null | undefined): string | null {
  return afterPrefix(paneKey, ITEM_PREFIX)
}

export function botItemNotificationTarget(
  worktreeId: string | undefined,
  paneKey: string | undefined
): BotItemNotificationTarget | undefined {
  const itemUid = botItemUidOfPaneKey(paneKey)
  if (itemUid && worktreeId && parseWorkspaceKey(worktreeId)?.type === 'folder') {
    return { worktreeId, itemUid }
  }
  return undefined
}
