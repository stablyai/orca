import type { TerminalCursorContext } from './terminal-composer-draft'

// Why: Antigravity draws ASCII `>` between full-width `─` rules, which the shared `❯`/`›`/`»`
// composer reader skips. Why String.raw: the orcad bundle must stay ASCII, and oxfmt unescapes \uXXXX in regex literals.
const OFFICIAL_MODE_PLACEHOLDER_RE =
  /^>\s+(?:auto mode: edits & safe commands auto-\s?approved|accept-edits mode: file edits auto-\s?approved|plan mode: research & plan only|best-of-n mode: parallel arms, \/model to pick models)\s+\(shift\+tab to cycle\)$/i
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

function isAntigravityComposerRule(row: string | undefined): boolean {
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

function joinAntigravityComposerTypedText(
  context: TerminalCursorContext,
  frame: AntigravityComposerFrame
): string | null {
  const first = (context.typedRows[frame.top + 1] ?? '').trimStart()
  if (!hasAntigravityCaret(first)) {
    return null
  }
  if (frame.bottom === 0) {
    return first.replace(/\s+/g, ' ').trim()
  }
  let joined = context.rowsBelowWrapped?.[0] ? first : first.trimEnd()
  for (let index = 0; index < frame.bottom; index += 1) {
    const row = context.typedRowsBelow[index] ?? ''
    const trimmed = row.trim()
    if (trimmed.length === 0 || hasAntigravityCaret(trimmed)) {
      return null
    }
    joined = context.rowsBelowWrapped?.[index]
      ? `${joined}${row}`
      : `${joined.trimEnd()} ${trimmed}`
  }
  return joined.replace(/\s+/g, ' ').trim()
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
  const joined = joinAntigravityComposerTypedText(context, frame)
  return joined === null || !OFFICIAL_MODE_PLACEHOLDER_RE.test(joined)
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
