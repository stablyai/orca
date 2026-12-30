/** 0 keeps Claude Code's own limit: 30 minutes for chats, which it runs as unattended sessions. */
export const CLAUDE_BACKGROUND_TIME_LIMIT_KEEP = 0
export const CLAUDE_BACKGROUND_TIME_LIMIT_MINUTE_CHOICES: readonly number[] = [
  CLAUDE_BACKGROUND_TIME_LIMIT_KEEP,
  60,
  120,
  240,
  480,
  1440
]
/** Claude Code clamps background time limits to 2^31-1 ms; this is that in whole minutes. */
export const CLAUDE_BACKGROUND_TIME_LIMIT_MAX_MINUTES = Math.floor(2_147_483_647 / 60_000)

/** Saved minutes, or keep when absent or unusable; persisted settings are untrusted. */
export function nativeChatClaudeBackgroundTimeLimitMinutes(
  settings: { readonly nativeChatClaudeBackgroundTimeLimitMinutes?: unknown } | null | undefined
): number {
  const minutes = settings?.nativeChatClaudeBackgroundTimeLimitMinutes
  return typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0
    ? minutes
    : CLAUDE_BACKGROUND_TIME_LIMIT_KEEP
}

/** The background time limit to ask Claude Code for; null keeps its own. */
export function claudeBackgroundTimeLimitMs(minutes: number): number | null {
  return minutes > 0
    ? Math.round(Math.min(minutes, CLAUDE_BACKGROUND_TIME_LIMIT_MAX_MINUTES) * 60_000)
    : null
}
