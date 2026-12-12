import type { TerminalCursorContext } from './terminal-composer-draft'

// Why: Antigravity draws ASCII `>` between full-width `─` rules, which the shared `❯`/`›`/`»`
// composer reader skips. Why String.raw: the orcad bundle must stay ASCII, and oxfmt unescapes \uXXXX in regex literals.
const OFFICIAL_MODE_PLACEHOLDERS = [
  '> auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
  '> accept-edits mode: file edits auto-approved (shift+tab to cycle)',
  '> plan mode: research & plan only (shift+tab to cycle)',
  '> request-review mode: file edits need approval (shift+tab to cycle)',
  '> best-of-n mode: parallel arms, /model to pick models (shift+tab to cycle)'
] as const
const SHORTCUTS_HINT_RE = /^\? for shortcuts/i
const NON_IDLE_FOOTER_RE = new RegExp(
  String.raw`esc to cancel|\u2191\/\u2193|enter\s+(?:select|confirm)|tab\s+complete`,
  'i'
)
const BRAILLE_SPINNER_RE = new RegExp(String.raw`^[\u2800-\u28ff]`)
const ANNOUNCEMENT_DISMISS_LINE_RE = new RegExp(
  String.raw`^(?:[\u2503\u2502\u2551|]\s*)?(?:press\s+)?(?:enter\/)?esc to dismiss(?:\s*[\u2503\u2502\u2551|])?$`,
  'i'
)
const BOX_BOTTOM_BORDER_RE = new RegExp(
  String.raw`^[\u2570\u2514\u2500\u256f\u2518\u255a\u2550\u255d]+$`
)
const TRAY_HEADER_RE = new RegExp(String.raw`^(?:[\u25cf\u25cb]\s+\S|\u2191\s+\d+\s+more$)`)
const MAX_STACKED_STATUS_ROWS = 3
const MAX_MODE_HINT_ROWS = 5

type AntigravityComposerFrame = {
  top: number
  cursorIndex: number
  bottom: number
}

export function isAntigravityComposerRule(row: string | undefined): boolean {
  const trimmed = row?.trim() ?? ''
  if (trimmed.length < 8) {
    return false
  }
  for (let index = 0; index < trimmed.length; index += 1) {
    if (trimmed[index] !== '\u2500') {
      return false
    }
  }
  return true
}

function hasAntigravityCaret(row: string | undefined): boolean {
  const trimmed = row?.trimStart() ?? ''
  return trimmed === '>' || trimmed.startsWith('> ') || trimmed.startsWith('>\t')
}

function findAntigravityComposerFrame(
  context: TerminalCursorContext
): AntigravityComposerFrame | null {
  const cursorIndex = context.rows.length - 1
  let top = cursorIndex
  while (top >= 0 && !isAntigravityComposerRule(context.rows[top])) {
    top -= 1
  }
  const bottom = context.rowsBelow.findIndex(isAntigravityComposerRule)
  if (
    top === -1 ||
    top === cursorIndex ||
    bottom === -1 ||
    !hasAntigravityCaret(context.rows[top + 1])
  ) {
    return null
  }
  return { top, cursorIndex, bottom }
}

function hasAntigravityTypedContent(
  context: TerminalCursorContext,
  frame: AntigravityComposerFrame
): boolean {
  const hasContinuation =
    context.typedRows.slice(frame.top + 2).some((row) => row.trim() !== '') ||
    context.typedRowsBelow.slice(0, frame.bottom).some((row) => row.trim() !== '')
  if (hasContinuation) {
    return true
  }
  const firstTyped = (context.typedRows[frame.top + 1] ?? '').trimStart()
  const afterCaret = firstTyped.startsWith('>') ? firstTyped.slice(1).trim() : firstTyped.trim()
  return afterCaret.length > 0
}

function matchesWrappedPlaceholder(normalizedRows: readonly string[], canonical: string): boolean {
  const first = normalizedRows[0]
  if (!canonical.startsWith(first)) {
    return false
  }
  let pos = first.length
  for (let index = 1; index < normalizedRows.length; index += 1) {
    if (canonical[pos] === ' ') {
      pos += 1
    }
    const segment = normalizedRows[index]
    if (!canonical.startsWith(segment, pos)) {
      return false
    }
    pos += segment.length
  }
  return pos === canonical.length
}

// agy 1.5.27+ ellipsizes the placeholder onto one row in narrow panes (#61853). The kept text must
// reach past the mode name (`> <mode> m`) so a short draft like `> plan...` is never the placeholder.
function matchesTruncatedPlaceholder(normalizedRow: string, canonical: string): boolean {
  if (!normalizedRow.endsWith('...')) {
    return false
  }
  const kept = normalizedRow.slice(0, -3).trimEnd()
  return kept.length > canonical.indexOf(' mode') + 1 && canonical.startsWith(kept)
}

/** Whether 1..5 composer rows match an official Antigravity mode placeholder (single-row, wrapped, or ellipsized). */
export function isOfficialAntigravityModePlaceholder(rows: readonly string[]): boolean {
  if (rows.length === 0 || rows.length > MAX_MODE_HINT_ROWS) {
    return false
  }
  const normalized: string[] = []
  for (let index = 0; index < rows.length; index += 1) {
    const line = rows[index].trim().replace(/\s+/g, ' ')
    if (line.length === 0 || (index > 0 && hasAntigravityCaret(line))) {
      return false
    }
    normalized.push(line.toLowerCase())
  }
  if (!normalized[0].startsWith('> ')) {
    return false
  }
  return OFFICIAL_MODE_PLACEHOLDERS.some(
    (canonical) =>
      matchesWrappedPlaceholder(normalized, canonical) ||
      (normalized.length === 1 && matchesTruncatedPlaceholder(normalized[0], canonical))
  )
}

/** Whether composer body rows are empty (`>`) or an official Antigravity mode placeholder. */
export function isAntigravityIdleComposerBody(rows: readonly string[]): boolean {
  return (rows.length === 1 && rows[0].trim() === '>') || isOfficialAntigravityModePlaceholder(rows)
}

function findBottomAntigravityComposerBodyRows(lines: readonly string[]): string[] | null {
  const trimmed = lines.map((line) => line.trim())
  const rules: number[] = []
  for (let index = 0; index < trimmed.length; index += 1) {
    if (isAntigravityComposerRule(trimmed[index])) {
      rules.push(index)
    }
  }
  for (let pair = rules.length - 1; pair >= 1; pair -= 1) {
    const top = rules[pair - 1]
    const bottom = rules[pair]
    if (bottom - top - 1 < 1 || !hasAntigravityCaret(trimmed[top + 1])) {
      continue
    }
    return trimmed.slice(top + 1, bottom)
  }
  return null
}

/** Whether the bottom-most framed `>` composer on screen holds only empty `>` or an official mode placeholder. */
export function hasAntigravityIdleComposerBody(lines: readonly string[]): boolean {
  const body = findBottomAntigravityComposerBodyRows(lines)
  return body !== null && isAntigravityIdleComposerBody(body)
}

/** Whether the bottom-most framed `>` composer on screen holds a user draft (non-empty and not an official mode placeholder). */
export function antigravityScreenLinesHoldDraft(lines: readonly string[]): boolean {
  const body = findBottomAntigravityComposerBodyRows(lines)
  return body !== null && !isAntigravityIdleComposerBody(body)
}

/** Whether Antigravity's `>` composer shows a typed draft, so mail must wait. False when the cursor
 *  is outside its framed `>` composer. Callers check that Antigravity is the pane's agent. */
export function antigravityComposerHoldsDraft(context: TerminalCursorContext): boolean {
  const frame = findAntigravityComposerFrame(context)
  if (!frame || !hasAntigravityTypedContent(context, frame)) {
    return false
  }
  // Only an un-dimmed official Antigravity mode placeholder with the cursor parked at `>` is exempt
  // (up to 5 soft-wrapped rows at 20 cols); any free-text draft—even recalled to col 3—stays a draft.
  if (
    frame.cursorIndex !== frame.top + 1 ||
    frame.bottom >= MAX_MODE_HINT_ROWS ||
    context.beforeCursor.trim() !== '>'
  ) {
    return true
  }
  const bodyRows = [
    context.typedRows[frame.top + 1] ?? '',
    ...context.typedRowsBelow.slice(0, frame.bottom)
  ]
  return !isOfficialAntigravityModePlaceholder(bodyRows)
}

function nonBlankTrimmed(rows: readonly string[]): string[] {
  const result: string[] = []
  for (const row of rows) {
    const trimmed = row.trim()
    if (trimmed.length > 0) {
      result.push(trimmed)
    }
  }
  return result
}

function hasDismissBannerAbove(above: readonly string[]): boolean {
  const last = above.at(-1)
  if (!last) {
    return false
  }
  const candidate = BOX_BOTTOM_BORDER_RE.test(last) ? above.at(-2) : last
  return candidate !== undefined && ANNOUNCEMENT_DISMISS_LINE_RE.test(candidate)
}

function hasShortcutsIdleFooter(footer: readonly string[]): boolean {
  if (footer.length === 0) {
    return false
  }
  let hintIndex = -1
  for (let index = 0; index < footer.length; index += 1) {
    const row = footer[index]
    if (NON_IDLE_FOOTER_RE.test(row) || BRAILLE_SPINNER_RE.test(row)) {
      return false
    }
    if (
      index + 1 < footer.length &&
      isAntigravityComposerRule(row) &&
      hasAntigravityCaret(footer[index + 1])
    ) {
      return false
    }
    if (SHORTCUTS_HINT_RE.test(row)) {
      if (hintIndex !== -1) {
        return false
      }
      hintIndex = index
    }
  }
  if (hintIndex === -1 || footer.length - 1 - hintIndex > MAX_STACKED_STATUS_ROWS) {
    return false
  }
  return (
    hintIndex === 0 ||
    (isAntigravityComposerRule(footer[hintIndex - 1]) && TRAY_HEADER_RE.test(footer[0]))
  )
}

/** Whether a caught-up cursor sits inside a framed Antigravity composer whose typed buffer is empty
 *  (bare `>` or SGR-dimmed placeholder only), anchored by `? for shortcuts` with no spinner or dismiss banner. */
export function isAntigravityEmptyIdleComposer(context: TerminalCursorContext): boolean {
  const frame = findAntigravityComposerFrame(context)
  if (!frame || hasAntigravityTypedContent(context, frame)) {
    return false
  }
  const above = nonBlankTrimmed(context.rows.slice(0, frame.top))
  if (hasDismissBannerAbove(above) || above.some((row) => BRAILLE_SPINNER_RE.test(row))) {
    return false
  }
  const footer = nonBlankTrimmed(context.rowsBelow.slice(frame.bottom + 1))
  return hasShortcutsIdleFooter(footer)
}
