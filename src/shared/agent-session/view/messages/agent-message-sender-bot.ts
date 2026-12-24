import type { AgentMessageSender } from '../../journal/agent-session-message-source'
import { folderWorkspaceKey, parseWorkspaceKey } from '../../../workspace/identity/workspace-scope'

export type SameHostBotRecord = {
  readonly name: string
  readonly folderWorkspaceId: string
  readonly chatSessionId?: string | null
}

export type SameHostBotIndex<T extends SameHostBotRecord> = {
  readonly byHomeWorktreeId: ReadonlyMap<string, T>
  readonly byChatSessionId: ReadonlyMap<string, T>
  readonly byLowerName: ReadonlyMap<string, T | null>
}

function normalizeBotLookupName(name: string | null | undefined): string {
  return name?.trim().toLowerCase() ?? ''
}

/** A display address can spell a live session. A local chat must carry its structured session. */
export function isLocalBotSender(
  sender: AgentMessageSender | undefined
): sender is AgentMessageSender {
  return Boolean(
    sender &&
    !sender.host &&
    !sender.botHostId &&
    !sender.botId &&
    !sender.teammate &&
    sender.party.orcaSessionId?.trim()
  )
}

export function isFolderSenderWorkspace(
  worktreeId: string | null | undefined
): worktreeId is string {
  return Boolean(worktreeId && parseWorkspaceKey(worktreeId)?.type === 'folder')
}

function buildSameHostBotIndex<T extends SameHostBotRecord>(
  bots: readonly T[]
): SameHostBotIndex<T> {
  const byHomeWorktreeId = new Map<string, T>()
  const byChatSessionId = new Map<string, T>()
  const byLowerName = new Map<string, T | null>()
  for (const bot of bots) {
    const homeId = folderWorkspaceKey(bot.folderWorkspaceId)
    if (!byHomeWorktreeId.has(homeId)) {
      byHomeWorktreeId.set(homeId, bot)
    }
    if (bot.chatSessionId && !byChatSessionId.has(bot.chatSessionId)) {
      byChatSessionId.set(bot.chatSessionId, bot)
    }
    const lowerName = normalizeBotLookupName(bot.name)
    if (lowerName) {
      byLowerName.set(lowerName, byLowerName.has(lowerName) ? null : bot)
    }
  }
  return { byHomeWorktreeId, byChatSessionId, byLowerName }
}

/** Per-snapshot WeakMap cache so repeated render lookups stay O(1) without leaking old snapshots. */
export function createSameHostBotIndexCache<T extends SameHostBotRecord>(): (
  bots: readonly T[]
) => SameHostBotIndex<T> {
  const cache = new WeakMap<readonly T[], SameHostBotIndex<T>>()
  return (bots) => {
    const cached = cache.get(bots)
    if (cached) {
      return cached
    }
    const index = buildSameHostBotIndex(bots)
    cache.set(bots, index)
    return index
  }
}

/** Resolves a same-host sender against one host's bot index: located home folder, Home Chat session,
 *  then unique bot name (failing closed on duplicate names). Never matches cross-host or teammate mail. */
export function resolveSameHostSenderBot<T extends SameHostBotRecord>(
  sender: AgentMessageSender | undefined,
  index: SameHostBotIndex<T> | null,
  locatedWorktreeId?: string | null
): T | null {
  if (!isLocalBotSender(sender) || !index) {
    return null
  }
  if (isFolderSenderWorkspace(locatedWorktreeId)) {
    const located = index.byHomeWorktreeId.get(locatedWorktreeId)
    if (located) {
      return located
    }
  }
  if (!sender.bot || !sender.party.orcaSessionId) {
    return null
  }
  const bySession = index.byChatSessionId.get(sender.party.orcaSessionId)
  if (bySession) {
    return bySession
  }
  const lowerName = normalizeBotLookupName(sender.name)
  return lowerName ? (index.byLowerName.get(lowerName) ?? null) : null
}

/** One sender's stable key, most specific identity first: the same derivation dedups a fold's
 *  dialog hosts, keys an avatar dialog on the lone row and on the fold host, and clears it on open. */
export function agentMessageSenderKey(sender: AgentMessageSender | undefined): string {
  if (!sender) {
    return ''
  }
  return (
    sender.party.orcaSessionId ||
    (sender.botId ? `${sender.botHostId ?? ''}:${sender.botId}` : '') ||
    sender.party.address ||
    sender.name ||
    ''
  )
}

export function senderBotMark<T>(
  sender: AgentMessageSender | undefined,
  catalog: T | null,
  carried: (identity: { name: string; avatar: string | null; address: string | null }) => T
): T | null {
  return (
    catalog ??
    (sender?.bot
      ? carried({
          name: sender.name ?? '',
          avatar: sender.botAvatar ?? null,
          address: sender.party.address ?? null
        })
      : null)
  )
}
