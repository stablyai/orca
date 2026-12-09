export type NativeChatIdleCompactionSettings = {
  /** Smallest context, in tokens, that idle compaction compacts; Claude Code's default is 200k. */
  nativeChatIdleCompactionMinTokens?: number
}

export const DEFAULT_NATIVE_CHAT_IDLE_COMPACTION_MIN_TOKENS = 200_000
/** Both idle compaction settings' defaults, so app defaults and host fallbacks can't drift apart. */
export const NATIVE_CHAT_IDLE_COMPACTION_DEFAULTS: {
  nativeChatIdleCompaction: boolean
  nativeChatIdleCompactionMinTokens: number
} = {
  nativeChatIdleCompaction: true,
  nativeChatIdleCompactionMinTokens: DEFAULT_NATIVE_CHAT_IDLE_COMPACTION_MIN_TOKENS
}
export const NATIVE_CHAT_IDLE_COMPACTION_MIN_TOKEN_CHOICES: readonly number[] = [
  100_000, 150_000, 200_000, 250_000, 300_000
]

/** Saved minimum, or the default when absent or unusable; persisted settings are untrusted.
 *  Same rule as the host-owned settings schema (positive integer), so the timer never uses a
 *  value Settings rejects and shows as the default. */
export function nativeChatIdleCompactionMinTokens(
  settings: { readonly nativeChatIdleCompactionMinTokens?: unknown } | null | undefined
): number {
  const tokens = settings?.nativeChatIdleCompactionMinTokens
  return typeof tokens === 'number' && Number.isInteger(tokens) && tokens > 0
    ? tokens
    : DEFAULT_NATIVE_CHAT_IDLE_COMPACTION_MIN_TOKENS
}
