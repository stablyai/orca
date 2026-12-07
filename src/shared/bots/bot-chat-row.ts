import type { AgentSessionRecord } from '../agent-session/lifecycle/agent-session-record'
import { chatModelState } from '../agent-session/options/model-fallback/chat-model-fallback'
import type { BotHomeOf } from './bot-home-of'

/** How a chat is printed and named in `--chat`; `--chat` takes it with or without the prefix. */
export const BOT_CHAT_ID_PREFIX = 'chat:'

/** One of a bot's chats, as `orca bot chats` lists it; `id` is its Orca session id, for `--chat`. */
export type BotChatRow = {
  id: string
  title: string | null
  lastActivityAt: number
  lastAsked: string | null
  lastSaid: string | null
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
  /** The model picked for the chat and the one its next send runs on; they differ only while a
   *  usage limit keeps the chat on its fallback. Absent from an older host. */
  model?: { preferred: string | null; effective: string | null; fallbackSince?: number }
  /** The saved account the chat last ran on; absent on the system default or before any run. */
  accountId?: string
}

/** Why one of a bot's chats takes no mail, from the delivery check's own refusal. */
export type BotChatUnreachable = 'ended' | 'other-host' | 'unverifiable'

/** A chat row's model and account, from the chat's own record. */
export function botChatRunFields(
  record: Pick<AgentSessionRecord, 'options' | 'modelFallback' | 'launchedAccount'>
): Pick<BotChatRow, 'model' | 'accountId'> {
  const { preferred, effective, fallback } = chatModelState(record)
  const accountId = record.launchedAccount?.accountId
  return {
    model: { preferred, effective, ...(fallback ? { fallbackSince: fallback.at } : {}) },
    ...(accountId ? { accountId } : {})
  }
}
