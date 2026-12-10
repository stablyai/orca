import type { AgentSessionRecord } from '../../lifecycle/agent-session-record'

/** Orca's move of a chat off its picked model at a usage limit. The pick stays in `options.model`;
 *  sends run on `to` until an account has room for `from` again. */
export type ChatModelFallback = {
  from: string
  to: string
  turnItemId: string
  at: number
}

// The send model's own limit, so a saved fallback is never one a send refuses.
const MAX_MODEL_CHARS = 256
const MAX_TURN_ITEM_ID_CHARS = 512

const isBounded = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max

export function isChatModelFallback(value: unknown): value is ChatModelFallback {
  return (
    typeof value === 'object' &&
    value !== null &&
    'from' in value &&
    isBounded(value.from, MAX_MODEL_CHARS) &&
    'to' in value &&
    isBounded(value.to, MAX_MODEL_CHARS) &&
    value.from !== value.to &&
    'turnItemId' in value &&
    isBounded(value.turnItemId, MAX_TURN_ITEM_ID_CHARS) &&
    'at' in value &&
    typeof value.at === 'number' &&
    Number.isFinite(value.at)
  )
}

export const sameChatModelFallback = (a: ChatModelFallback, b: ChatModelFallback): boolean =>
  a.turnItemId === b.turnItemId && a.at === b.at && a.from === b.from && a.to === b.to

/** `modelFallback` is read as saved: a malformed one counts as none. */
type ModelFacts = Pick<AgentSessionRecord, 'options'> & { modelFallback?: unknown }

/** The fallback in force: a malformed one, or one for a model the chat no longer picks, is none. */
export function activeChatModelFallback(record: ModelFacts): ChatModelFallback | null {
  const fallback = record.modelFallback
  return isChatModelFallback(fallback) && record.options?.model === fallback.from ? fallback : null
}

/** The model a send runs on while a fallback is in force; a send that names another model keeps it. */
export function chatSendModel(
  record: ModelFacts,
  sendModel: string | undefined
): string | undefined {
  const fallback = activeChatModelFallback(record)
  return fallback && (sendModel === undefined || sendModel === fallback.from)
    ? fallback.to
    : undefined
}

export type ModelUsageWindow = 'fableWeekly'

/** The usage window that meters one model apart from the account's shared windows. */
export function modelUsageWindow(
  provider: string,
  model: string | null | undefined
): ModelUsageWindow | undefined {
  return provider === 'claude' && /^(?:claude-)?fable(?:[-[]|$)/i.test(model ?? '')
    ? 'fableWeekly'
    : undefined
}

export type SharedModelFallback<Chat> = { to: string; chats: readonly Chat[] }

/** One account selection serves every chat it moves, so the chats on a model with its own window
 *  fall back together or not at all. A chat on another model runs on that account as it is. */
export function sharedModelFallback<Chat extends { record: Pick<AgentSessionRecord, 'options'> }>(
  provider: string,
  chats: readonly Chat[],
  fallbackOf: ((record: Chat['record']) => string | undefined) | undefined
): SharedModelFallback<Chat> | undefined {
  const metered = chats.filter(({ record }) => modelUsageWindow(provider, record.options?.model))
  const to = metered.length ? fallbackOf?.(metered[0].record) : undefined
  return to &&
    !modelUsageWindow(provider, to) &&
    metered.every(({ record }) => fallbackOf?.(record) === to)
    ? { to, chats: metered }
    : undefined
}
