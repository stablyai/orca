import { terminalDisplayWidth } from '../display-width/terminal-display-width'
import { detectDshComposerDraft } from './dsh-composer-draft'
import { isStockPlaceholder } from './terminal-composer-stock-placeholder'

/** Screen columns from `start` up to, not including, `end`. */
export type TerminalPaneColumns = { start: number; end: number }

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
  rawAfterCursor: string
  cursorHidden: boolean
  cursorViewportRow: number
  /** Read only while the native cursor is hidden; absent means unknown. */
  activeBuffer?: 'normal' | 'alternate'
  cursorInverse?: boolean
  /** The program asked for focus reports, so it may stop painting its caret while unfocused. */
  focusReporting?: boolean
  /** Where the cursor's pane stands in a screen split into side-by-side panes; the rows here are that pane alone. */
  paneColumns?: TerminalPaneColumns
}

export type TerminalComposerDraft = {
  text: string
  promptRow: number
  cursorRow: number
  endRow: number
  promptGlyph: '❯' | '›' | '»'
  /** Set when Claude's composer shows only `text` of a taller draft: `text`, padded with empty lines for the
   *  other rows, so that its line count is the whole draft's height. */
  scrolledText?: string
}

type TerminalComposerMatch = TerminalComposerDraft & { placeholder: boolean }

const COMPOSER_PROMPT_PREFIX = /^(?:\s*[\u276F\u203A\u00BB]\s?|!(?:\s|$))/
export const COMPOSER_FRAME_LINE = /^[\u2500\u2501-]{8,}\s*$/
// Full-screen Claude scrolls a tall draft, prompt glyph included; its rules then count the rows out of view.
const ROWS_HIDDEN_ABOVE = /^\u2500+ \u2191 (\d+) more /
const ROWS_HIDDEN_BELOW = /^\u2500+ \u2193 (\d+) more /
// More rows than any clear can empty; a higher count, which a screen can fake, says nothing more.
const MAX_COUNTED_ROWS = 20
export const COMPOSER_TOP_FRAME_PREFIX = /^(?:[\u2500\u2501-]{8,}|\u2500+ \u2191 \d+ more )/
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

function findComposerBottomFrame(context: TerminalCursorContext): number {
  const plain = context.rowsBelow.findIndex(
    (row) => COMPOSER_FRAME_LINE.test(row) || ROWS_HIDDEN_BELOW.test(row)
  )
  if (plain !== -1) {
    return plain
  }
  // Claude's /buddy can share the rule's row and continue beside the status line.
  const decorated = context.rowsBelow.findLastIndex((row, index) => {
    const rule = /^\u2500{8,}(?= {2,}\S)/.exec(row)
    if (
      !rule ||
      context.rowsBelowWrapped?.[index] !== false ||
      context.rowsBelowWrapped[index + 1] !== false
    ) {
      return false
    }
    const status = (context.rowsBelow[index + 1] ?? '').trimEnd()
    const gap = status.lastIndexOf('  ')
    return gap !== -1 && terminalDisplayWidth(status.slice(0, gap + 2)) >= rule[0].length
  })
  if (decorated === -1) {
    return -1
  }
  const prompt = context.rows.findLast(
    (row, index) => !context.rowsWrapped?.[index] && COMPOSER_PROMPT_PREFIX.test(row)
  )
  return prompt && /^(?:\s*\u276F|!\u00a0)/.test(prompt) ? decorated : -1
}

function composerContinuationRows(
  context: TerminalCursorContext,
  afterCursor: string,
  codexFooterIndex: number,
  bottomFrame: number,
  typedOnly: boolean
): { text: string; wrapped: boolean }[] {
  if (!afterCursor.trim() && !context.typedRowsBelow.some((row) => row.trim())) {
    return []
  }
  const continuation: { text: string; wrapped: boolean }[] = []
  const hasTypedContinuationAfter = context.rowsBelow.map(() => false)
  let hasFollowingTyped = false
  for (let index = context.rowsBelow.length - 1; index >= 0; index -= 1) {
    if (index === bottomFrame || index === codexFooterIndex) {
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
    if (index === bottomFrame || index === codexFooterIndex) {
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

// Why: a program that asked for focus reports stops painting its caret while unfocused. Text only right
// of that cursor may be a suggestion, which a light theme doesn't dim, so it proves nothing. Typed reads
// drop dim text, so for them a dim suggestion alone still leaves the box empty.
function isUnfocusedComposer(
  context: TerminalCursorContext,
  cursorOnPromptRow: boolean,
  typedOnly: boolean
): boolean {
  return (
    context.focusReporting === true &&
    (!cursorOnPromptRow ||
      !(typedOnly ? context.afterCursor : context.rawAfterCursor).trim() ||
      Boolean(context.beforeCursor.replace(COMPOSER_PROMPT_PREFIX, '').trim()))
  )
}

// Why: Claude's default caret hides the native cursor and parks it at a painted caret cell. That paint
// drops on focus-out, so it is required only where another program's alternate-screen frame could
// mimic the box; a complete frame with the cursor inside is always required.
function isHiddenComposerCaret(
  context: TerminalCursorContext,
  cursorOnPromptRow: boolean,
  closedByFrame: boolean,
  typedOnly: boolean
): boolean {
  return (
    closedByFrame &&
    (!cursorOnPromptRow || /^\s*\u276F/.test(context.beforeCursor)) &&
    (context.activeBuffer === 'normal' ||
      context.cursorInverse === true ||
      isUnfocusedComposer(context, cursorOnPromptRow, typedOnly))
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

/** Codex and Claude show a typed `!` in place of their prompt: Codex in bold, Claude between its rules
 *  and before a no-break space. That is never a suggestion, so it needs no painted caret. */
function shellPromptGlyph(
  context: TerminalCursorContext,
  index: number,
  closedByFrame: boolean
): '❯' | '›' | undefined {
  const row = context.rows[index] ?? ''
  if (context.promptGlyphBoldRows[index] === true && /^!(?: |$)/.test(row)) {
    return '›'
  }
  return closedByFrame &&
    row.startsWith('!\u00a0') &&
    COMPOSER_TOP_FRAME_PREFIX.test(context.rows[index - 1] ?? '')
    ? '❯'
    : undefined
}

function isClaudePrompt(
  context: TerminalCursorContext,
  index: number,
  closedByFrame: boolean,
  scrolled: boolean,
  typedOnly: boolean
): boolean {
  const top = context.rows[index - 1] ?? ''
  // Placeholders and suggestions fit the box, so text in a scrolled one is a draft wherever the cursor is.
  const cursorOnPromptRow = index === context.rows.length - 1 && !scrolled
  return (
    (COMPOSER_FRAME_LINE.test(top) ||
      (closedByFrame && COMPOSER_TOP_FRAME_PREFIX.test(top.trimStart()))) &&
    (!context.cursorHidden ||
      shellPromptGlyph(context, index, closedByFrame) !== undefined ||
      isHiddenComposerCaret(context, cursorOnPromptRow, closedByFrame, typedOnly))
  )
}

function hiddenRowCount(rule: RegExp, row = ''): number {
  return Number(rule.exec(row)?.[1] ?? 0)
}

function padToRowCount(text: string, rowCount: number): string {
  const missing = Math.min(rowCount, MAX_COUNTED_ROWS) - text.split('\n').length
  return text + '\n'.repeat(Math.max(0, missing))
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
  const typedAfter = isCaretOverDimSuggestion(context) ? '' : context.afterCursor
  let afterCursor = typedOnly ? typedAfter : typedAfter || context.rawAfterCursor
  const bottomFrame = findComposerBottomFrame(context)
  let continuationRows = composerContinuationRows(
    context,
    afterCursor,
    codexFooterIndex,
    bottomFrame,
    typedOnly
  )
  // Why: the continuation walk stops at the row that would close the frame. It also stops at the draft's
  // last empty rows and, when typed-only, at dim suggestion rows, which still sit inside the frame.
  const readRowsBelow = typedOnly ? context.typedRowsBelow : context.rowsBelow
  let frameIndex = continuationRows.length
  while (frameIndex < bottomFrame && !(readRowsBelow[frameIndex] ?? '').trim()) {
    frameIndex += 1
  }
  const closedByFrame = frameIndex === bottomFrame
  const hiddenBelow = closedByFrame
    ? hiddenRowCount(ROWS_HIDDEN_BELOW, context.rowsBelow[bottomFrame])
    : 0
  for (let index = cursorIndex; index >= 0; index -= 1) {
    const row = context.rows[index] ?? ''
    const shell = shellPromptGlyph(context, index, closedByFrame)
    const hiddenAbove = closedByFrame
      ? hiddenRowCount(ROWS_HIDDEN_ABOVE, context.rows[index - 1])
      : 0
    const scrolled = hiddenAbove + hiddenBelow > 0
    const matched = shell ?? (hiddenAbove ? '❯' : row.match(/^\s*([\u276F\u203A\u00BB])/)?.[1])
    const glyph = (['❯', '›', '»'] as const).find((candidate) => candidate === matched)
    // Why the walk goes on otherwise: a line of the draft can start with a prompt sign too, as a command
    // copied from a terminal does.
    if (
      glyph &&
      (glyph === '❯'
        ? isClaudePrompt(context, index, closedByFrame, scrolled, typedOnly)
        : isCodexPrompt(context, index, codexFooterIndex, frameIndex, typedOnly))
    ) {
      // Typed-only reads already drop dim placeholders; undimmed text that matches one is the user's.
      // Shell mode shows none, so there it is part of the command.
      const placeholder =
        !typedOnly && !shell && !scrolled && isStockPlaceholder(afterCursor, continuationRows)
      if (placeholder) {
        afterCursor = ''
        continuationRows = []
      }
      const cursorText = `${context.beforeCursor}${afterCursor}`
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
      const typed = lines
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
      // Why a lone `!` counts: whatever Orca adds after it runs as a shell command.
      const text = shell ? `!${typed}` : typed
      if (!text && !placeholder && !typedOnly && !scrolled) {
        return null
      }
      const visibleRows = cursorIndex - index + 1 + bottomFrame
      return {
        text,
        promptRow: context.cursorViewportRow - (cursorIndex - index),
        cursorRow: context.cursorViewportRow,
        endRow: context.cursorViewportRow + continuationRows.length,
        promptGlyph: glyph,
        placeholder: !text && placeholder,
        scrolledText: scrolled
          ? padToRowCount(text, hiddenAbove + visibleRows + hiddenBelow)
          : undefined
      }
    }
    if (row.length > 0 && context.rowsWrapped?.[index] !== true && !/^\s/.test(row)) {
      return null
    }
  }
  return null
}

export function hasClaudeComposer(context: TerminalCursorContext | null): boolean {
  return detectTerminalComposer(context, true)?.promptGlyph === '❯'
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
    promptGlyph: match.promptGlyph,
    scrolledText: match.scrolledText
  }
}

/** The user's own text in the composer, '' when it holds only a placeholder or a dim suggestion, null when no composer is visible or it is scrolled. */
export function readTerminalComposerTypedText(
  context: TerminalCursorContext | null | undefined
): string | null {
  const dsh = detectDshComposerDraft(context)
  if (dsh) {
    return dsh.text
  }
  const match = detectTerminalComposer(context, true)
  return match && match.scrolledText === undefined ? match.text : null
}

// Frames the draft reader does not accept: Grok's box, and Muse's rule with its voice hint.
const EMPTY_FRAME_TOP = /^\s*(?:\u256D\u2500{8,}.*\u256E|\u2500{2} .+ \u2500{8,})\s*$/
const EMPTY_FRAME_BOTTOM = /^\s*(?:\u2570\u2500{8,}.*\u256F|\u2500{8,})\s*$/

/** Whether the cursor sits in a framed one-line composer that holds nothing at all. */
export function isFramedTerminalComposerEmpty(
  context: TerminalCursorContext | null | undefined
): boolean {
  return (
    context != null &&
    !context.cursorHidden &&
    /^\s*(?:\u2502\s*)?\u276F\s*$/.test(context.beforeCursor) &&
    /^\s*\u2502?\s*$/.test(context.rawAfterCursor) &&
    EMPTY_FRAME_TOP.test(context.rows.at(-2) ?? '') &&
    EMPTY_FRAME_BOTTOM.test(context.rowsBelow[0] ?? '')
  )
}

/** Whether the agent would run text added to its composer as a shell command. */
export function isTerminalComposerInShellMode(
  context: TerminalCursorContext | null | undefined
): boolean {
  return readTerminalComposerTypedText(context)?.startsWith('!') === true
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
  const onlyDimAfterCursor = !context.afterCursor.trim() || isCaretOverDimSuggestion(context)
  return (
    (onlyDimAfterCursor && detectTerminalComposer(context, true) !== null) ||
    detectTerminalComposer(context)?.placeholder === true
  )
}
