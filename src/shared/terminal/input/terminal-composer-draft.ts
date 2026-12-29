import { detectDshComposerDraft } from './dsh-composer-draft'
import { isStockPlaceholder } from './terminal-composer-stock-placeholder'

export type TerminalCursorContext = {
  rows: string[]
  typedRows: string[]
  promptGlyphBoldRows: boolean[]
  rowsWrapped?: boolean[]
  rowsBelow: string[]
  typedRowsBelow: string[]
  rowsBelowWrapped?: boolean[]
  rowsBelowCustomForeground?: boolean[]
  /** Rows on a background fill, as Codex paints its composer but not its footer. */
  rowsBelowFilled?: boolean[]
  cursorRowFilled?: boolean
  beforeCursor: string
  afterCursor: string
  /** Every glyph of `afterCursor` has a set, non-bold foreground, as an undimmed placeholder is painted. */
  afterCursorPlaceholderStyle?: boolean
  claudeHintStyle?: boolean
  afterCursorPlain?: boolean
  rawAfterCursor: string
  cursorHidden: boolean
  cursorViewportRow: number
  /** Read only while the native cursor is hidden; absent means unknown. */
  activeBuffer?: 'normal' | 'alternate'
  cursorInverse?: boolean
}

export type TerminalComposerDraft = {
  text: string
  promptRow: number
  cursorRow: number
  endRow: number
  promptGlyph: '❯' | '›' | '»'
}

type TerminalComposerMatch = TerminalComposerDraft & { placeholder: boolean }

const COMPOSER_PROMPT_PREFIX = /^(?:\s*[\u276F\u203A\u00BB]\s?|! )/
export const COMPOSER_FRAME_LINE = /^[\u2500\u2501-]{8,}\s*$/
export const COMPOSER_TOP_FRAME_PREFIX = /^[\u2500\u2501-]{8,}/
// Codex can follow the model with reasoning effort and service tier (`gpt-5.4 high Fast`).
const CODEX_FOOTER_LINE = /^\s*(?:gpt-\S+|o\d\S*)(?:\s+[\w-]+){0,2}\s+[\u00B7\u2022]\s+\S.*$/i
// Codex marks rows scrolled out of view with a dim arrow (U+2191, U+2193) right of the first or last row.
const CODEX_SCROLL_INDICATOR_END = /[\u2191\u2193]\s*$/

function endsInCodexScrollIndicator(row = '', typedRow = ''): boolean {
  // Only the arrow is dim: the draft's own line may end in one too.
  return (
    CODEX_SCROLL_INDICATOR_END.test(row) &&
    row.replace(CODEX_SCROLL_INDICATOR_END, '').trimEnd() === typedRow.trimEnd()
  )
}

function isCodexPrompt(
  context: TerminalCursorContext,
  index: number,
  footerIndex: number,
  belowIndex: number,
  typedOnly: boolean
): boolean {
  if (context.cursorHidden || context.promptGlyphBoldRows[index] !== true) {
    return false
  }
  // A tall draft shows only in part and can displace the footer, so typed reads stay null (#51750).
  if (
    endsInCodexScrollIndicator(context.rows[index], context.typedRows[index]) ||
    endsInCodexScrollIndicator(context.rows.at(-1), context.typedRows.at(-1)) ||
    context.rowsBelow.some((row, at) => endsInCodexScrollIndicator(row, context.typedRowsBelow[at]))
  ) {
    return !typedOnly
  }
  return (
    footerIndex !== -1 ||
    (COMPOSER_FRAME_LINE.test(context.rows[index - 1] ?? '') &&
      // Blank rows here are the draft's own trailing newlines.
      COMPOSER_FRAME_LINE.test(
        context.rowsBelow.slice(belowIndex).find((row) => row.trim()) ?? ''
      )) ||
    // A filled box without its footer has no proven end.
    (!typedOnly && context.cursorRowFilled === true)
  )
}

function composerContinuationRows(
  context: TerminalCursorContext,
  afterCursor: string,
  codexFooterIndex: number,
  typedOnly: boolean
): { text: string; wrapped: boolean }[] {
  if (!afterCursor.trim() && !context.typedRowsBelow.some((row) => row.trim())) {
    return []
  }
  const continuation: { text: string; wrapped: boolean }[] = []
  const hasTypedContinuationAfter = context.rowsBelow.map(() => false)
  let hasFollowingTyped = false
  for (let index = context.rowsBelow.length - 1; index >= 0; index -= 1) {
    const raw = context.rowsBelow[index] ?? ''
    if (COMPOSER_FRAME_LINE.test(raw) || index === codexFooterIndex) {
      hasFollowingTyped = false
      continue
    }
    hasTypedContinuationAfter[index] = hasFollowingTyped
    if ((context.typedRowsBelow[index] ?? '').trim()) {
      hasFollowingTyped = true
    }
  }
  for (let index = 0; index < context.rowsBelow.length; index += 1) {
    const raw = context.rowsBelow[index] ?? ''
    if (COMPOSER_FRAME_LINE.test(raw) || index === codexFooterIndex) {
      break
    }
    const typed = context.typedRowsBelow[index] ?? ''
    if (!(typedOnly ? typed : raw).trim() && !hasTypedContinuationAfter[index]) {
      break
    }
    continuation.push({
      text: typed.trim() || typedOnly ? typed : raw,
      wrapped: context.rowsBelowWrapped?.[index] ?? false
    })
  }
  return continuation
}

function hasFooterGap(context: TerminalCursorContext, index: number): boolean {
  return index > 0 && !(context.rowsBelow[index - 1] ?? '').trim()
}

function isCodexFooterRow(context: TerminalCursorContext, index: number): boolean {
  if (context.rowsBelowFilled?.[index]) {
    return false
  }
  const row = context.rowsBelow[index] ?? ''
  const undimmed = context.typedRowsBelow[index] ?? ''
  const gap = hasFooterGap(context, index)
  const isDimmedFooter = gap && !undimmed.trim() && context.rowsBelowWrapped?.[index] === false
  const isColoredFooter =
    gap &&
    context.rowsBelowCustomForeground?.[index] === true &&
    context.rowsBelowWrapped?.[index] === false
  return isDimmedFooter || isColoredFooter || CODEX_FOOTER_LINE.test(row)
}

function findCodexFooterIndex(context: TerminalCursorContext): number {
  const last = context.rowsBelow.findLastIndex((row) => row.trim())
  if (last === -1 || isCodexFooterRow(context, last)) {
    return last
  }
  // Codex shares up to four rows between wrapped status and hints.
  for (let index = last; index >= 0 && index > last - 4; index -= 1) {
    const row = context.rowsBelow[index] ?? ''
    if (!row.trim() || COMPOSER_FRAME_LINE.test(row)) {
      break
    }
    if (hasFooterGap(context, index)) {
      return isCodexFooterRow(context, index) ? index : -1
    }
  }
  return -1
}

// Why: Claude's default caret hides the native cursor and parks it at a painted caret cell. That paint
// drops on focus-out, so it is required only where another program's alternate-screen frame could
// mimic the box; a complete frame with the cursor inside is always required.
function isHiddenComposerCaret(
  context: TerminalCursorContext,
  cursorOnPromptRow: boolean,
  closedByFrame: boolean
): boolean {
  return (
    closedByFrame &&
    (!cursorOnPromptRow || /^\s*\u276F/.test(context.beforeCursor)) &&
    (context.activeBuffer === 'normal' || context.cursorInverse === true)
  )
}

// Why: Claude paints its caret over a suggestion's first glyph undimmed and dims the rest (#40195).
function isCaretOverDimSuggestion(context: TerminalCursorContext): boolean {
  const painted = context.afterCursor
  const raw = context.rawAfterCursor
  return (
    context.cursorInverse === true &&
    [...painted].length === 1 &&
    raw.length > painted.length &&
    raw.startsWith(painted) &&
    // Why: on a typed word's last glyph the caret sits before a dim hint and the glyph is real.
    (!context.beforeCursor.replace(COMPOSER_PROMPT_PREFIX, '').trim() ||
      !/\s/.test(raw[painted.length] ?? ''))
  )
}

export function isClaudeComposerStart(context: TerminalCursorContext): boolean {
  return context.beforeCursor.trim() === '❯' && COMPOSER_FRAME_LINE.test(context.rowsBelow[0] ?? '')
}

function isClaudeHint(context: TerminalCursorContext): boolean {
  return (
    context.claudeHintStyle === true &&
    !context.afterCursor.startsWith('/') &&
    context.rawAfterCursor === context.afterCursor &&
    isClaudeComposerStart(context)
  )
}

/** A painted caret can hide a typed first glyph. NO_COLOR can also hide a placeholder's style. */
export function claudeComposerSuggestion(
  context: TerminalCursorContext
): 'confirmed' | 'ambiguous' | undefined {
  if (!isClaudeComposerStart(context) || !context.rawAfterCursor.trim()) {
    return undefined
  }
  if (!context.afterCursor.trim() || isClaudeHint(context)) {
    return 'confirmed'
  }
  if (
    isCaretOverDimSuggestion(context) ||
    (context.rowsBelowCustomForeground?.[0] === false &&
      context.afterCursorPlain &&
      context.rawAfterCursor === context.afterCursor &&
      isStockPlaceholder(context.afterCursor, []))
  ) {
    return 'ambiguous'
  }
  return undefined
}

function detectTerminalComposer(
  context: TerminalCursorContext | null | undefined,
  typedOnly = false
): TerminalComposerMatch | null {
  if (!context || context.rows.length === 0) {
    return null
  }
  const cursorIndex = context.rows.length - 1
  const codexFooterIndex = findCodexFooterIndex(context)
  const dimSuggestion = isCaretOverDimSuggestion(context)
  const typedAfter = isClaudeHint(context) || dimSuggestion ? '' : context.afterCursor
  let afterCursor = typedOnly ? typedAfter : typedAfter || context.rawAfterCursor
  let continuationRows = composerContinuationRows(context, afterCursor, codexFooterIndex, typedOnly)
  // Why: the continuation walk stops at the row that would close the frame; typed-only walks also
  // stop at dim suggestion rows, which still sit inside the frame.
  let frameIndex = continuationRows.length
  while (
    typedOnly &&
    (context.rowsBelow[frameIndex] ?? '').trim() &&
    !(context.typedRowsBelow[frameIndex] ?? '').trim() &&
    !COMPOSER_FRAME_LINE.test(context.rowsBelow[frameIndex] ?? '')
  ) {
    frameIndex += 1
  }
  const closedByFrame = COMPOSER_FRAME_LINE.test(context.rowsBelow[frameIndex] ?? '')
  // Ctrl+A can put a literal Try "…" under the caret. Let the typed read check its style.
  const placeholder =
    !typedOnly &&
    (!context.beforeCursor.trimStart().startsWith('❯') ||
      !context.afterCursor.trim() ||
      (dimSuggestion && !isClaudeComposerStart(context))) &&
    isStockPlaceholder(afterCursor, continuationRows)
  if (placeholder) {
    afterCursor = ''
    continuationRows = []
  }
  const cursorText = `${context.beforeCursor}${afterCursor}`
  for (let index = cursorIndex; index >= 0; index -= 1) {
    const row = context.rows[index] ?? ''
    // Codex paints the typed ! as a bold prompt. Keep it in the draft under the regular prompt.
    const shell = row.startsWith('! ') && context.promptGlyphBoldRows[index] === true
    const matched = shell ? '›' : row.match(/^\s*([\u276F\u203A\u00BB])/)?.[1]
    const glyph = (['❯', '›', '»'] as const).find((candidate) => candidate === matched)
    if (glyph) {
      if (glyph === '❯') {
        const top = context.rows[index - 1] ?? ''
        if (
          (!COMPOSER_FRAME_LINE.test(top) &&
            (!COMPOSER_TOP_FRAME_PREFIX.test(top.trimStart()) || !closedByFrame)) ||
          (context.cursorHidden &&
            !isHiddenComposerCaret(context, index === cursorIndex, closedByFrame))
        ) {
          return null
        }
      } else if (!isCodexPrompt(context, index, codexFooterIndex, frameIndex, typedOnly)) {
        return null
      }
      const lines: { text: string; wrapped: boolean }[] =
        index === cursorIndex
          ? [
              { text: cursorText.replace(COMPOSER_PROMPT_PREFIX, ''), wrapped: false },
              ...continuationRows
            ]
          : [
              {
                text: (context.typedRows[index] ?? row).replace(COMPOSER_PROMPT_PREFIX, ''),
                wrapped: false
              },
              ...context.typedRows.slice(index + 1, cursorIndex).map((text, offset) => ({
                text,
                wrapped: context.rowsWrapped?.[index + 1 + offset] ?? false
              })),
              {
                text: cursorText,
                wrapped: context.rowsWrapped?.[cursorIndex] ?? false
              },
              ...continuationRows
            ]
      // The agent pads continuation rows to the width of its prompt; deeper indentation is the user's.
      const layoutPadding = typedOnly ? (row.match(COMPOSER_PROMPT_PREFIX)?.[0].length ?? 0) : 0
      const text = lines
        .map((line, lineIndex) => {
          const continuesPrevious = lineIndex > 0 && line.wrapped
          const continuesNext = lines[lineIndex + 1]?.wrapped ?? false
          const start = continuesPrevious ? '' : lineIndex > 0 ? '\n' : ''
          const content = continuesPrevious
            ? line.text
            : typedOnly && lineIndex > 0
              ? line.text.slice(Math.min(layoutPadding, line.text.search(/\S|$/)))
              : line.text.trimStart()
          return `${start}${continuesNext ? content : content.trimEnd()}`
        })
        .join('')
        .trim()
      if (!text && !placeholder && !typedOnly) {
        return null
      }
      return {
        text: shell && text ? `!${text}` : text,
        promptRow: context.cursorViewportRow - (cursorIndex - index),
        cursorRow: context.cursorViewportRow,
        endRow: context.cursorViewportRow + continuationRows.length,
        promptGlyph: glyph,
        placeholder: !text && placeholder
      }
    }
    if (row.length > 0 && context.rowsWrapped?.[index] !== true && !/^\s/.test(row)) {
      return null
    }
  }
  return null
}

export function detectTerminalComposerDraft(
  context: TerminalCursorContext | null | undefined
): TerminalComposerDraft | null {
  const dsh = detectDshComposerDraft(context)
  if (dsh) {
    return dsh
  }
  const match = detectTerminalComposer(context)
  if (!match || match.placeholder) {
    return null
  }
  return {
    text: match.text,
    promptRow: match.promptRow,
    cursorRow: match.cursorRow,
    endRow: match.endRow,
    promptGlyph: match.promptGlyph
  }
}

/** The user's own text in the composer, '' when it holds only a placeholder or a dim suggestion, null when no composer is visible. */
export function readTerminalComposerTypedText(
  context: TerminalCursorContext | null | undefined
): string | null {
  return (
    detectDshComposerDraft(context)?.text ?? detectTerminalComposer(context, true)?.text ?? null
  )
}

/** True when a verified composer paints only a placeholder, suggestion or dim hint right of its cursor. */
export function hasTerminalComposerPlaceholder(
  context: TerminalCursorContext | null | undefined
): boolean {
  if (!context?.rawAfterCursor.trim()) {
    return false
  }
  // Why: the IME overlay redraws the row from the cursor without cell attributes, so a dim tail turns white.
  // Exclude boxed composers whose right border sits in rawAfterCursor and may be dim.
  const onlyHintAfterCursor =
    !context.afterCursor.trim() || isCaretOverDimSuggestion(context) || isClaudeHint(context)
  return (
    (onlyHintAfterCursor && detectTerminalComposer(context, true) !== null) ||
    detectTerminalComposer(context)?.placeholder === true
  )
}
