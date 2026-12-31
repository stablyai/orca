import {
  COMPOSER_FRAME_LINE,
  detectTerminalComposerDraft,
  readTerminalComposerTypedText,
  type TerminalCursorContext
} from './terminal-composer-draft'

/**
 * Claude's suggested next prompt: the text its verified composer paints when the user typed nothing,
 * whole: the frame below closes the box, and Claude did not cut it short to fit a narrow pane.
 * Typed text with a command's argument hint, and a stock placeholder, are not one.
 */
export function readClaudeComposerSuggestion(
  context: TerminalCursorContext | null | undefined
): string | null {
  const draft =
    readTerminalComposerTypedText(context) === '' ? detectTerminalComposerDraft(context) : null
  if (!context || !draft || draft.promptGlyph !== '❯') {
    return null
  }
  const closing = context.rowsBelow[draft.endRow - draft.cursorRow] ?? ''
  // Why: a pane too narrow for it gets one row ending in an ellipsis, not a wrapped suggestion.
  const whole = COMPOSER_FRAME_LINE.test(closing) && !draft.text.endsWith('…')
  return draft.text && whole ? draft.text : null
}
