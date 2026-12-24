/** What pressing Escape in the chat composer does while a turn is running. */
export type NativeChatEscapeStopBehavior = 'stop' | 'confirm' | 'ignore'

export const NATIVE_CHAT_ESCAPE_CONFIRM_MS = 2_000

export function nativeChatEscapeStopBehavior(
  settings: { readonly nativeChatEscapeToStop?: unknown } | null | undefined
): NativeChatEscapeStopBehavior {
  const value = settings?.nativeChatEscapeToStop
  return value === 'confirm' || value === 'ignore' ? value : 'stop'
}

export type NativeChatEscapeConfirmPending = {
  readonly scopeKey: string
  readonly draft: string
  readonly at: number
}

export type NativeChatEscapeDecision =
  | { readonly action: 'ignore'; readonly pending: NativeChatEscapeConfirmPending | null }
  | { readonly action: 'arm'; readonly pending: NativeChatEscapeConfirmPending }
  | { readonly action: 'interrupt'; readonly pending: null }

/** Decide whether an Escape press interrupts, arms confirmation, or does nothing. */
export function decideNativeChatEscapeStop(input: {
  behavior: NativeChatEscapeStopBehavior
  repeated: boolean
  needsConfirmation: boolean
  pending: NativeChatEscapeConfirmPending | null
  scopeKey: string
  draft: string
  now: number
  confirmWindowMs?: number
}): NativeChatEscapeDecision {
  const {
    behavior,
    repeated,
    needsConfirmation,
    pending,
    scopeKey,
    draft,
    now,
    confirmWindowMs = NATIVE_CHAT_ESCAPE_CONFIRM_MS
  } = input
  if (behavior === 'ignore') {
    return { action: 'ignore', pending: null }
  }
  if (behavior === 'stop') {
    return repeated ? { action: 'ignore', pending: null } : { action: 'interrupt', pending: null }
  }
  if (repeated) {
    return { action: 'ignore', pending: null }
  }
  if (!needsConfirmation) {
    return { action: 'interrupt', pending: null }
  }
  const elapsed = pending ? now - pending.at : -1
  if (
    !pending ||
    pending.scopeKey !== scopeKey ||
    pending.draft !== draft ||
    elapsed < 0 ||
    elapsed > confirmWindowMs
  ) {
    return { action: 'arm', pending: { scopeKey, draft, at: now } }
  }
  return { action: 'interrupt', pending: null }
}
