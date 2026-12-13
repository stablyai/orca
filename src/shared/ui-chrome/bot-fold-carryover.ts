import {
  BOT_CHAT_FOLDS_MAX,
  botChatFoldPrefix,
  normalizeBotChatFolds,
  type BotChatFold
} from '../bots/bot-chat-tree'
import { persistedUIValuesEqual } from '../collections/persisted-ui-equality'
import { getLineageGroupKey } from '../sidebar-list/sections/group-keys'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  type BotWindowClaim,
  type ClaimItemIdentity,
  type WindowClaim
} from '../window-ownership/window-claims'
import type { TransferReason } from '../window-ownership/window-ownership-contracts'

export type BotFoldTarget = Pick<BotWindowClaim, 'hostId' | 'botId' | 'homeWorkspaceKey'>

export type BotFoldStateSlice = {
  readonly collapsedGroups?: readonly string[]
  readonly botChatFolds?: Readonly<Record<string, BotChatFold>>
}

export type BotFoldMove = {
  readonly bot: BotFoldTarget
  readonly fromWindowKey: string
  readonly toWindowKey: string
}

export type BotFoldCarryOverEntry = {
  readonly bot: BotFoldTarget
  readonly source: BotFoldStateSlice
}

export type BotFoldCarryOverResult = {
  readonly collapsedGroups: string[]
  readonly botChatFolds: Record<string, BotChatFold>
  readonly changed: boolean
}

export function botRowCollapseKey(bot: Pick<BotFoldTarget, 'homeWorkspaceKey'>): string {
  return getLineageGroupKey(bot.homeWorkspaceKey)
}

function dedupeStrings(values: readonly string[] | undefined): string[] {
  if (!values || values.length === 0) {
    return []
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value)
      out.push(value)
    }
  }
  return out
}

function sameFoldEntries(
  left: readonly [string, BotChatFold][],
  right: readonly [string, BotChatFold][]
): boolean {
  if (left.length !== right.length) {
    return false
  }
  const rightMap = new Map(right)
  return left.every(([key, value]) => rightMap.get(key) === value)
}

/** Carry each moved bot's row collapse bit and chat folds from its source window onto target without disturbing unrelated keys. */
export function applyBotFoldsCarryOver(
  target: BotFoldStateSlice,
  moves: readonly BotFoldCarryOverEntry[]
): BotFoldCarryOverResult {
  const initialCollapsed = dedupeStrings(target.collapsedGroups)
  const initialChatFolds = normalizeBotChatFolds(target.botChatFolds)
  if (moves.length === 0) {
    return {
      collapsedGroups: initialCollapsed,
      botChatFolds: initialChatFolds,
      changed: false
    }
  }

  let nextCollapsed = [...initialCollapsed]
  const collapsedSet = new Set(nextCollapsed)
  let nextChatEntries = Object.entries(initialChatFolds)
  let chatFoldsChanged = false

  for (const { bot, source } of moves) {
    const rowKey = botRowCollapseKey(bot)
    const shouldCollapse = source.collapsedGroups?.includes(rowKey) === true
    if (shouldCollapse && !collapsedSet.has(rowKey)) {
      collapsedSet.add(rowKey)
      nextCollapsed.push(rowKey)
    } else if (!shouldCollapse && collapsedSet.has(rowKey)) {
      collapsedSet.delete(rowKey)
      nextCollapsed = nextCollapsed.filter((key) => key !== rowKey)
    }

    const prefix = botChatFoldPrefix(bot.hostId, bot.botId)
    const sourceChatFolds = normalizeBotChatFolds(source.botChatFolds)
    const sourceEntries = Object.entries(sourceChatFolds).filter(([key]) => key.startsWith(prefix))
    const currentEntries = nextChatEntries.filter(([key]) => key.startsWith(prefix))
    if (!sameFoldEntries(currentEntries, sourceEntries)) {
      nextChatEntries = nextChatEntries
        .filter(([key]) => !key.startsWith(prefix))
        .concat(sourceEntries)
      chatFoldsChanged = true
    }
  }

  const nextChatFolds = chatFoldsChanged
    ? Object.fromEntries(nextChatEntries.slice(-BOT_CHAT_FOLDS_MAX))
    : initialChatFolds
  const changed =
    !persistedUIValuesEqual(target.collapsedGroups ?? [], nextCollapsed) ||
    !persistedUIValuesEqual(initialChatFolds, nextChatFolds)

  return {
    collapsedGroups: nextCollapsed,
    botChatFolds: nextChatFolds,
    changed
  }
}

/** Extract only the chat fold entries belonging to bot claims (used when upgrading pre-isolation window restore records). */
export function pickBotChatFoldsForClaims(
  sourceChatFolds: Readonly<Record<string, BotChatFold>> | undefined,
  claims: readonly WindowClaim[]
): Record<string, BotChatFold> {
  const prefixes: string[] = []
  for (const claim of claims) {
    if (claim.kind === 'bot') {
      prefixes.push(botChatFoldPrefix(claim.hostId, claim.botId))
    }
  }
  if (prefixes.length === 0) {
    return {}
  }
  const normalized = normalizeBotChatFolds(sourceChatFolds)
  const picked = Object.entries(normalized).filter(([key]) =>
    prefixes.some((prefix) => key.startsWith(prefix))
  )
  return Object.fromEntries(picked.slice(-BOT_CHAT_FOLDS_MAX))
}

/** Diff previous and next window claim tables to find every bot whose owning window changed. */
export function collectMovedBotClaims(
  prevClaimsByWindow: ReadonlyMap<string, readonly WindowClaim[]>,
  prevClaimByItem: ReadonlyMap<ClaimItemIdentity, string>,
  nextClaimsByWindow: ReadonlyMap<string, readonly WindowClaim[]>,
  nextClaimByItem: ReadonlyMap<ClaimItemIdentity, string>,
  reason: TransferReason
): BotFoldMove[] {
  if (reason === 'item-gone') {
    return []
  }
  const moves: BotFoldMove[] = []
  for (const [toWindowKey, claims] of nextClaimsByWindow) {
    for (const claim of claims) {
      if (claim.kind !== 'bot') {
        continue
      }
      const fromWindowKey = prevClaimByItem.get(claimItemIdentity(claim)) ?? MAIN_WINDOW_KEY
      if (fromWindowKey !== toWindowKey) {
        moves.push({ bot: claim, fromWindowKey, toWindowKey })
      }
    }
  }
  for (const [fromWindowKey, claims] of prevClaimsByWindow) {
    for (const claim of claims) {
      if (claim.kind !== 'bot') {
        continue
      }
      if (!nextClaimByItem.has(claimItemIdentity(claim))) {
        moves.push({ bot: claim, fromWindowKey, toWindowKey: MAIN_WINDOW_KEY })
      }
    }
  }
  return moves
}
