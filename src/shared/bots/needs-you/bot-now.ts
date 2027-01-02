// What a bot is doing now: the one owner of what needs the owner and what is working, for its panel
// header, Activity tab, panel toggle and the Activity list's sections alike.
import type { AgentDotState } from '../../agent-dot-state'
import type { AgentStatusState } from '../../agent-status/contracts/agent-status-types'
import type { BotActivity, BotSessionActivityRow } from '../work/bot-activity-model'
import type { BotAutomationRow } from '../automations/bot-automation-rows'
import type { BotChatTreeChat } from '../chat-tree/bot-chat-tree'
import type { PairedServerAskCard } from '../../rpc-contract/paired-server-asks-params'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { BotWish } from '../wishes/bot-wish'
import { botWishKey, botWishRests } from '../wishes/bot-wish-card'
import { scopeBotActivityForStatus, type BotOthersWorkScope } from '../sharing/bot-others-work'

/** Something only the owner can move. Up next is the bot's suggestions, never one of these. */
export type BotNeed<Connector = never, Request = never> =
  /** The Home chat asks the owner something. */
  | { kind: 'chat'; key: string }
  /** A side chat, or an automation run's chat, asks the owner something. */
  | { kind: 'side-chat'; key: string; sessionId: string; title: string }
  /** A worker, thread or run chat waits on an approval or an answer. A failed run is never one:
   *  its automation's row says so. */
  | { kind: 'session'; key: string; row: BotSessionActivityRow }
  /** A connector the owner must sign in to or fix, as its own state says now. */
  | { kind: 'connector'; key: string; connector: Connector }
  /** Someone asked for access to the bot. */
  | { kind: 'access'; key: string; request: Request }
  /** Somebody wants the bot's soul or memory changed, which its reader decides. */
  | { kind: 'wish'; key: string; wish: BotWish }
  /** An agent on a paired server wants to message the bot; a person answers its card. */
  | { kind: 'paired-ask'; key: string; card: PairedServerAskCard }

export type BotNow<Connector = never, Request = never> = {
  /** Every need, whoever's work it is: what the Activity list shows. */
  needs: BotNeed<Connector, Request>[]
  /** Its reader's own needs (`botNowForReader`), which `needsYou` counts. */
  ownNeeds: BotNeed<Connector, Request>[]
  /**
   * Automations whose newest run stopped for a sign-in, listed with the connector needs that likely
   * stopped them and not counted on their own: signing in is one action. Runs don't name the
   * connector, so with no connector needing the owner they are history, not a need.
   */
  stoppedForSignIn: BotAutomationRow[]
  needsYou: number
  /** Still open and not waiting on the owner: the Home chat replying, or a worker, thread or run. */
  working: number
}

type BotNowInput<Connector, Request> = {
  /** `automations` lists every automation, so a failed run never scrolls out like a capped feed row. */
  activity: Pick<BotActivity, 'workers' | 'inProgress' | 'automations'>
  /** The Home chat's own status; Activity lists only the work around it. */
  chatState: AgentStatusState | null
  /** The bot's connectors that need the owner. */
  connectors?: readonly (Connector & { key: string })[]
  accessRequests?: readonly (Request & { requestId: string })[]
  /** Side and automation run chats waiting on the owner (`botWaitingChats`); a chat that `activity`
   *  already lists as waiting is counted there once. */
  waitingChats?: readonly BotWaitingChat[]
  /** Paired servers' agents waiting to message the bot. */
  pairedAsks?: readonly PairedServerAskCard[]
  wishes?: readonly BotWish[]
}

/** A chat from the bot's chat tree that waits on the owner. */
type BotWaitingChat = {
  sessionId: string
  /** The session running it now, when a /clear moved it past `sessionId`. */
  liveSessionId?: string
  title: string
}

/** The tree's side and automation run chats waiting on the owner, as the phone lists them: a run's chat
 *  has no row of its own once the run is over, so this is the only way to it. Home is the `chat` need,
 *  an outside thread's chat is its Activity row, and a terminal run has no session to open. */
export function botWaitingChats(chats: readonly BotChatTreeChat[]): BotWaitingChat[] {
  return chats.flatMap((chat) =>
    (chat.origin === 'side' || chat.origin === 'automation') &&
    chat.live === 'needs-you' &&
    !chat.closed &&
    !chat.run
      ? [{ sessionId: chat.chatId, liveSessionId: chat.liveSessionId, title: chat.title }]
      : []
  )
}

/** Whether an activity row's dot means it waits on the owner rather than working. */
export function botActivityRowWaitsOnOwner(dot: AgentDotState | null): boolean {
  return dot === 'blocked' || dot === 'waiting' || dot === 'permission'
}

const CHAT_KEY = 'chat'

function botNow<Connector = never, Request = never>({
  activity,
  chatState,
  connectors = [],
  accessRequests = [],
  waitingChats = [],
  pairedAsks = [],
  wishes = []
}: BotNowInput<Connector, Request>): BotNow<Connector, Request> {
  const live = [...activity.workers, ...activity.inProgress]
  const needs: BotNeed<Connector, Request>[] = []
  let working = 0
  for (const request of accessRequests) {
    needs.push({ kind: 'access', key: `access:${request.requestId}`, request })
  }
  for (const wish of wishes) {
    needs.push({ kind: 'wish', key: botWishKey(wish.id), wish })
  }
  if (chatState === 'blocked' || chatState === 'waiting') {
    needs.push({ kind: 'chat', key: CHAT_KEY })
  } else if (chatState === 'working') {
    working += 1
  }
  // A chat that a waiting run or thread row already stands for is counted once, there.
  const askingSessions = new Set(
    live.flatMap((row) =>
      row.kind !== 'worker' && row.sessionId && botActivityRowWaitsOnOwner(row.dot)
        ? [row.sessionId]
        : []
    )
  )
  for (const { liveSessionId, ...chat } of waitingChats) {
    if (
      !askingSessions.has(chat.sessionId) &&
      !(liveSessionId && askingSessions.has(liveSessionId))
    ) {
      needs.push({ kind: 'side-chat', key: `side-chat:${chat.sessionId}`, ...chat })
    }
  }
  for (const row of live) {
    if (botActivityRowWaitsOnOwner(row.dot)) {
      needs.push({ kind: 'session', key: row.key, row })
    } else {
      working += 1
    }
  }
  for (const connector of connectors) {
    needs.push({ kind: 'connector', key: `connector:${connector.key}`, connector })
  }
  for (const card of pairedAsks) {
    needs.push({ kind: 'paired-ask', key: `paired-ask:${card.messageId}`, card })
  }
  const stoppedForSignIn =
    connectors.length > 0 ? activity.automations.filter((row) => row.needsSignIn === true) : []
  const ownNeeds = needs.filter(botNeedWaits)
  return { needs, ownNeeds, stoppedForSignIn, needsYou: ownNeeds.length, working }
}

/** Whether it counts. A wish that rests is listed too, or nobody could reach it if the bot never answers. */
export const botNeedWaits = (need: BotNeed<unknown, unknown>): boolean =>
  need.kind !== 'wish' || !botWishRests(need.wish)

/** `botNow` as its reader counts it: every need listed, but only their own work counted (needs you,
 *  working), other people's chats, workers and runs left out (`BotOthersWorkScope`). */
export function botNowForReader<Connector = never, Request = never>(
  input: BotNowInput<Connector, Request>,
  scope: BotOthersWorkScope,
  agentHostId: ExecutionHostId
): BotNow<Connector, Request> {
  const all = botNow(input)
  const activity = scopeBotActivityForStatus(input.activity, scope, agentHostId)
  const waitingChats = input.waitingChats?.filter((chat) => !scope.hasChat(chat.sessionId))
  if (activity === input.activity && waitingChats?.length === input.waitingChats?.length) {
    return all
  }
  const own = botNow({ ...input, activity, waitingChats })
  return { ...all, ownNeeds: own.ownNeeds, needsYou: own.needsYou, working: own.working }
}

/**
 * The one Needs you count: the Items tab badge, the panel toggle, the bot line's count and the phone
 * tab read it unfiltered; the group heading reads it for the rows a filter shows. Orca's asks (never
 * runs a sign-in stopped, which are listed beside them as context) plus Needs you items that aren't stale.
 */
export function botNeedsYouCount(asks: number, items: number): number {
  return asks + items
}
