import type { TerminalCursorContext } from './terminal-composer-draft'

// Copilot 1.0.114-1.0.116 renders its borderless composer with a heavy vertical bar `┃` (U+2503)
// holding collapsed multi-line pastes like `┃ [Paste #1 - 68 lines]` (#44248). Callers scope to Copilot.
const COPILOT_BAR_PASTE_CHIP = new RegExp(String.raw`^\s*\u2503\s+(\[Paste #1 - \d+ lines?\])\s*$`)

export function readCopilotBarPasteDraft(
  context: TerminalCursorContext | null | undefined
): string | null {
  if (
    !context ||
    context.rows.length === 0 ||
    (context.cursorHidden && context.cursorInverse !== true)
  ) {
    return null
  }
  const cursorRowText = `${context.beforeCursor}${context.afterCursor || context.rawAfterCursor}`
  return COPILOT_BAR_PASTE_CHIP.exec(cursorRowText)?.[1] ?? null
}

/** Prefer user-typed composer text, but retain Copilot's hidden paste chip for held-prompt retries. */
export function readCopilotPromptDraftForRetry(
  composerDraft: string | undefined,
  context: TerminalCursorContext | null | undefined
): string | undefined {
  return composerDraft || readCopilotBarPasteDraft(context) || undefined
}
