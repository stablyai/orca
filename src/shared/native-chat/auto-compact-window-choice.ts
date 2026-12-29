import { autoCompactWindowTokens } from '../agent-session/options/auto-compact-window'
import { formatContextTokenCount } from './native-chat-context-usage-summary'

/** The sizes offered as stops; the CLI's `--autocompact` takes any other. */
export const AUTO_COMPACT_WINDOW_STOPS = [400_000, 600_000, 800_000, 1_000_000] as const

/** `400k`, `1M`; null for a choice that names no size. */
export function autoCompactWindowSizeLabel(value: string): string | null {
  const tokens = autoCompactWindowTokens(value)
  return tokens === null ? null : formatContextTokenCount(tokens)
}

/** The conversation already fills the picked window, so Claude compacts it on the next message. */
export function autoCompactWindowAlreadyFull(value: string, usedTokens: number | null): boolean {
  const tokens = autoCompactWindowTokens(value)
  return tokens !== null && usedTokens !== null && usedTokens >= tokens
}
