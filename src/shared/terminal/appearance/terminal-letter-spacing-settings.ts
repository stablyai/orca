export const DEFAULT_TERMINAL_LETTER_SPACING = 0
export const MIN_TERMINAL_LETTER_SPACING = -5
export const MAX_TERMINAL_LETTER_SPACING = 20

/** Extra whole pixels between terminal cells. Missing values load as 0. */
export type TerminalLetterSpacingSettings = {
  terminalLetterSpacing?: number
}

/** xterm adds this many whole pixels to each cell; bounds keep persisted values from collapsing cells. */
export function normalizeTerminalLetterSpacing(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_TERMINAL_LETTER_SPACING
  }
  return Math.min(
    MAX_TERMINAL_LETTER_SPACING,
    Math.max(MIN_TERMINAL_LETTER_SPACING, Math.round(value))
  )
}
