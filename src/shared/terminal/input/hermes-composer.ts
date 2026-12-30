import type { TerminalCursorCell, TerminalCursorLine } from './terminal-cursor-line-context'

export type HermesTerminalBufferCell = TerminalCursorCell & {
  isFgRGB(): boolean | number
  isFgPalette(): boolean | number
  getFgColor(): number
  isBgRGB(): boolean | number
  isBgPalette(): boolean | number
  getBgColor(): number
}

export type HermesTerminalBufferSource<
  Cell extends HermesTerminalBufferCell = HermesTerminalBufferCell
> = {
  readonly cols: number
  readonly rows: number
  readonly modes: { readonly showCursor: boolean }
  readonly buffer: {
    readonly active: {
      readonly viewportY: number
      getLine(row: number): TerminalCursorLine<Cell> | undefined
      getNullCell?(): Cell
    }
  }
}

// ASCII-safe regexes: orcad bundles must stay ASCII and oxfmt unescapes \uXXXX in regex literals.
const PAINTS_NOTHING_RE = new RegExp(String.raw`^[\s\u2800]*$`)
// Keep in sync with src/main/runtime/agent-state-rules/hermes.json.
const HERMES_READY_STATUS_RE = new RegExp(
  String.raw`^\u2500 (?:(?:\u26A1|\u{1F50B}) \d{1,3}% \u2502 )?ready [\u2502|]`,
  'iu'
)
const HERMES_PROMPT_PREFIX_RE = new RegExp(
  String.raw`^(?:[a-z0-9][a-z0-9_-]{0,63} )?(?:\u276F|\u2694|\u03A8|\u25C9|\u2726) `
)
const HERMES_SUGGESTION_SUFFIX_RE = new RegExp(String.raw`\s+\u21E5 Tab$`)

export const HERMES_SUGGESTION_KEY_HINT = '\u21E5 Tab'
const MIN_REST_VISIBLE_GLYPHS = 4

type FirstCellBackground = {
  rgb: boolean
  palette: boolean
  color: number
}

function matchesFirstBackgroundColor(
  cell: HermesTerminalBufferCell,
  firstBg: FirstCellBackground
): boolean {
  if (cell.isFgDefault()) {
    return false
  }
  return (
    Boolean(cell.isFgRGB()) === firstBg.rgb &&
    Boolean(cell.isFgPalette()) === firstBg.palette &&
    cell.getFgColor() === firstBg.color
  )
}

/** Fast pre-check before inspecting live emulator cells. */
export function mayShowHermesGhostSuggestion(lines: readonly string[]): boolean {
  const last = lines.at(-1)
  const prev = lines.at(-2)
  return Boolean(
    (last?.includes(HERMES_SUGGESTION_KEY_HINT) && prev) ||
    (prev?.includes(HERMES_SUGGESTION_KEY_HINT) && last)
  )
}

function readTrimmedRowText<Cell extends HermesTerminalBufferCell>(
  line: TerminalCursorLine<Cell> | undefined
): string {
  const text = line?.translateToString(true).trim() ?? ''
  return PAINTS_NOTHING_RE.test(text) ? '' : text
}

function findSuggestionStartColumn<Cell extends HermesTerminalBufferCell>(
  line: TerminalCursorLine<Cell>,
  prefix: string,
  scanEnd: number,
  reusableCell: Cell | undefined
): number {
  let seenPrefix = ''
  let x = 0
  while (x < scanEnd) {
    const cell = line.getCell(x, reusableCell)
    const width = cell?.getWidth() ?? 0
    if (!cell || width === 0) {
      x += 1
      continue
    }
    const chars = cell.getChars() || ' '
    if (seenPrefix.length === 0 && !chars.trim()) {
      x += width
      continue
    }
    seenPrefix += chars
    x += width
    if (seenPrefix.length >= prefix.length) {
      return seenPrefix === prefix ? x : -1
    }
  }
  return -1
}

function readHintChipBackground(cell: HermesTerminalBufferCell): FirstCellBackground | null {
  if (cell.isBgDefault() || cell.isInverse() || cell.isBold() || cell.isDim()) {
    return null
  }
  return {
    rgb: Boolean(cell.isBgRGB()),
    palette: Boolean(cell.isBgPalette()),
    color: cell.getBgColor()
  }
}

function restMatchesHintColor<Cell extends HermesTerminalBufferCell>(
  line: TerminalCursorLine<Cell>,
  fromCol: number,
  scanEnd: number,
  firstBg: FirstCellBackground,
  reusableCell: Cell | undefined
): boolean {
  let restVisibleCount = 0
  for (let col = fromCol; col < scanEnd; col += 1) {
    const cell = line.getCell(col, reusableCell)
    if (!cell || cell.getWidth() === 0) {
      continue
    }
    if (!cell.isBgDefault() || cell.isInverse() || cell.isBold()) {
      return false
    }
    if (!cell.getChars().trim()) {
      continue
    }
    if (cell.isDim() || !matchesFirstBackgroundColor(cell, firstBg)) {
      return false
    }
    restVisibleCount += 1
  }
  return restVisibleCount >= MIN_REST_VISIBLE_GLYPHS
}

/**
 * Verify that `rowIndex` is a single-row Hermes prompt showing an unaccepted ghost suggestion
 * (`<suggestion>  ⇥ Tab`), rather than user-typed text that happens to end with `⇥ Tab`.
 *
 * Hermes TUI (`ui-tui/src/components/textInput.tsx`) renders an unaccepted placeholder/suggestion
 * with the hardware cursor hidden (`\x1b[?25l`), painting the first glyph as a synthetic hint
 * cursor chip (`bg = theme.color.muted`, contrasting ink, never SGR dim/inverse) and the remaining
 * glyphs in that exact same foreground color (`fg = theme.color.muted`, default bg). Real typed
 * drafts (focused native cursor, unfocused SGR-inverse caret, selection, dim-only text, or plain
 * NO_COLOR text) never satisfy this proof and therefore continue to hold.
 */
function isVerifiedHermesGhostSuggestionLine<Cell extends HermesTerminalBufferCell>(
  terminal: HermesTerminalBufferSource<Cell>,
  rowIndex: number,
  trimmed: string
): boolean {
  if (terminal.modes.showCursor) {
    return false
  }
  const buffer = terminal.buffer.active
  const line = buffer.getLine(rowIndex)
  if (!line || line.isWrapped || buffer.getLine(rowIndex + 1)?.isWrapped) {
    return false
  }
  const prefixMatch = HERMES_PROMPT_PREFIX_RE.exec(trimmed)
  if (!prefixMatch) {
    return false
  }
  const afterPrefix = trimmed.slice(prefixMatch[0].length)
  const suffixMatch = HERMES_SUGGESTION_SUFFIX_RE.exec(afterPrefix)
  if (!suffixMatch || !afterPrefix.slice(0, suffixMatch.index).trim()) {
    return false
  }

  const reusableCell = buffer.getNullCell?.()
  const scanEnd = Math.min(terminal.cols, line.getTrimmedLength?.() ?? line.length)
  const suggestionStartCol = findSuggestionStartColumn(line, prefixMatch[0], scanEnd, reusableCell)
  if (suggestionStartCol === -1 || suggestionStartCol >= scanEnd) {
    return false
  }

  const firstCell = line.getCell(suggestionStartCol, reusableCell)
  if (!firstCell || firstCell.getWidth() === 0 || !firstCell.getChars().trim()) {
    return false
  }
  const firstBg = readHintChipBackground(firstCell)
  return (
    firstBg !== null &&
    restMatchesHintColor(
      line,
      suggestionStartCol + firstCell.getWidth(),
      scanEnd,
      firstBg,
      reusableCell
    )
  )
}

/**
 * True when the live Hermes viewport ends with a ready status row paired with an adjacent
 * recognized prompt whose inline `⇥ Tab` suggestion is verified as ghost-styled (not typed).
 * Covers both `display.tui_statusbar: top` (default) and `display.tui_statusbar: bottom`.
 */
export function hasVerifiedHermesGhostSuggestion<Cell extends HermesTerminalBufferCell>(
  terminal: HermesTerminalBufferSource<Cell>
): boolean {
  const buffer = terminal.buffer.active
  const topRow = buffer.viewportY
  const bottomRow = buffer.viewportY + terminal.rows - 1
  let lowerRow = -1
  let lowerText = ''
  let upperRow = -1
  let upperText = ''

  for (let row = bottomRow; row >= topRow; row -= 1) {
    const text = readTrimmedRowText(buffer.getLine(row))
    if (!text) {
      continue
    }
    if (lowerRow === -1) {
      lowerRow = row
      lowerText = text
    } else {
      upperRow = row
      upperText = text
      break
    }
  }
  if (upperRow === -1) {
    return false
  }

  if (
    HERMES_READY_STATUS_RE.test(upperText) &&
    isVerifiedHermesGhostSuggestionLine(terminal, lowerRow, lowerText)
  ) {
    return true
  }
  return (
    HERMES_READY_STATUS_RE.test(lowerText) &&
    isVerifiedHermesGhostSuggestionLine(terminal, upperRow, upperText)
  )
}
