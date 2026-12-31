/** What pressing Escape in the chat composer does while a turn is running. */
export type NativeChatEscapeStopBehavior = 'stop' | 'confirm' | 'ignore'

/** How long the first Escape waits for the second. */
export const NATIVE_CHAT_ESCAPE_CONFIRM_MS = 2_000

/** Absent or unknown means `confirm`: a stray Escape must not end a long turn. */
export function nativeChatEscapeStopBehavior(
  settings: { readonly nativeChatEscapeToStop?: unknown } | null | undefined
): NativeChatEscapeStopBehavior {
  const value = settings?.nativeChatEscapeToStop
  return value === 'stop' || value === 'ignore' ? value : 'confirm'
}
