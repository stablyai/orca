import type { AgentSessionRecord } from '../../lifecycle/agent-session-record'

/** Orca's move of a chat off its picked model at a usage limit. The pick stays in `options.model`;
 *  sends run on `to` until an account has room for `from` again. */
export type ChatModelFallback = {
  from: string
  to: string
  turnItemId: string
  at: number
}

const MAX_MODEL_CHARS = 512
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

/** `modelFallback` is read as saved: a malformed one counts as none. */
type ModelFacts = Pick<AgentSessionRecord, 'options'> & { modelFallback?: unknown }

/** The fallback in force: a malformed one, or one for a model the chat no longer picks, is none. */
export function activeChatModelFallback(record: ModelFacts): ChatModelFallback | null {
  const fallback = record.modelFallback
  return isChatModelFallback(fallback) && record.options?.model === fallback.from ? fallback : null
}

export type ChatModelState = {
  /** The model picked for the chat; a usage limit never changes it. */
  preferred: string | null
  /** The model the chat's next send runs on. */
  effective: string | null
  fallback: ChatModelFallback | null
}

export function chatModelState(record: ModelFacts): ChatModelState {
  const preferred = record.options?.model || null
  const fallback = activeChatModelFallback(record)
  return { preferred, effective: fallback?.to ?? preferred, fallback }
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

/** One account selection serves every chat it moves, so they fall back together or not at all. */
export function sharedModelFallback<Chat extends { record: AgentSessionRecord }>(
  provider: string,
  chats: readonly Chat[],
  fallbackOf: ((record: AgentSessionRecord) => string | undefined) | undefined
): { to: string; chats: readonly Chat[] } | undefined {
  const metered = chats.filter(({ record }) => modelUsageWindow(provider, record.options?.model))
  const to = metered.length ? fallbackOf?.(metered[0].record) : undefined
  return to && metered.every(({ record }) => fallbackOf?.(record) === to)
    ? { to, chats: metered }
    : undefined
}
