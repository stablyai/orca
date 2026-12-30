import type { BotHomeOf } from './bot-home-of'
import type { BotChatTreeWorker } from '../chat-tree/bot-chat-tree'
import type { AgentSessionLastTurn } from '../../agent-session/lifecycle/records/agent-session-last-turn'

/** How a chat is printed and named in `--chat`; `--chat` takes it with or without the prefix. */
export const BOT_CHAT_ID_PREFIX = 'chat:'

export type BotChatWorker = {
  dispatchId: string
  title: string
  state: 'running' | 'needs-you' | 'asking-bot' | 'waiting-on-background' | 'unreachable'
}

export function activeBotChatWorkerState(worker: BotChatTreeWorker): BotChatWorker['state'] | null {
  if (
    !worker.dispatchId ||
    worker.note === 'automation-terminal' ||
    worker.note === 'handed-over' ||
    worker.settledAt !== undefined ||
    worker.neverStarted
  ) {
    return null
  }
  if (worker.state === 'running') {
    return worker.waitsOnBackground ? 'waiting-on-background' : worker.idle ? null : 'running'
  }
  return worker.state === 'done' || worker.state === 'failed' ? null : worker.state
}

/** One of a bot's chats, as `orca bot chats` lists it; `id` is its Orca session id, for `--chat`. */
export type BotChatRow = {
  id: string
  title: string | null
  lastActivityAt: number
  lastAsked: string | null
  lastSaid: string | null
  /** Active dispatches by originating chat. Absent on older hosts or when not requested or available. */
  workers?: BotChatWorker[]
  /** Last persisted turn edge, not live activity; absent before any saved turn or on older hosts. */
  lastTurn?: Pick<AgentSessionLastTurn, 'state' | 'outcome' | 'at'>
  /** A Home Chat: its owner's, which `--to bot:<name>` without --chat reaches, or a teammate's. */
  home: boolean
  /** Whose Home Chat it is; absent for any other chat, and from older hosts. */
  homeOf?: BotHomeOf
  /** The chat asking for the list. */
  self: boolean
  /** Takes no mail now: the delivery check refuses it (closed, run elsewhere, or not checkable). */
  closed: boolean
  /** Why a closed chat takes no mail; absent while it takes mail, and from an older host. */
  reason?: BotChatUnreachable
}

/** Why one of a bot's chats takes no mail, from the delivery check's own refusal. */
export type BotChatUnreachable = 'ended' | 'other-host' | 'unverifiable'

/** What `orca bot chats close` did with one chat; `reason` says in words why it stayed open.
 *  `tab-closed`: it answers a conversation in another app, so only its tab went. */
export type BotChatCloseOutcome = { chatId: string; title: string | null } & (
  | { status: 'closed' | 'already-closed' | 'tab-closed' }
  | { status: 'refused'; reason: string }
)
