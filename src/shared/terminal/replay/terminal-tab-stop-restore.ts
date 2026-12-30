// SerializeAddon writes cells and modes but not HTS tab stops, so `tabs -4` or a TUI's own stops reverted to every 8 columns after a restore.

const DEFAULT_TAB_STOP_WIDTH = 8

/** Private xterm surface; optional because an xterm upgrade can move or drop it. */
type TerminalWithTabStopsCore = {
  readonly cols: number
  readonly rows: number
  _core?: { buffer?: { tabs?: Record<number, boolean> } }
}

/** The active buffer's tab stops as TBC + HTS, or '' when unreadable. Defaults are written too,
 *  because a replay into a live pane keeps whatever stops it had. Moves the cursor, so callers must restore it. */
export function buildTabStopRestoreSequence(terminal: TerminalWithTabStopsCore): string {
  const tabs = terminal._core?.buffer?.tabs
  if (!tabs || typeof tabs !== 'object') {
    return ''
  }
  const stops: number[] = []
  for (const key of Object.keys(tabs)) {
    const col = Number(key)
    if (
      Number.isInteger(col) &&
      col >= 0 &&
      col < terminal.cols &&
      tabs[Math.trunc(col)] === true
    ) {
      stops.push(col)
    }
  }
  stops.sort((a, b) => a - b)
  return buildTabStopSequence(stops)
}

/** Default stops for a new process in a pane `cols` wide. Ends in DECRC, so the cursor must be saved first. */
export function buildDefaultTabStopSequence(cols: number): string {
  const stops = Array.from(
    { length: Math.ceil(cols / DEFAULT_TAB_STOP_WIDTH) },
    (_, index) => index * DEFAULT_TAB_STOP_WIDTH
  )
  return `${buildTabStopSequence(stops)}\x1b8`
}

function buildTabStopSequence(stops: readonly number[]): string {
  // Only the column matters for HTS; row 1 stays addressable under any margins or origin mode.
  return `\x1b[3g${stops.map((x) => `\x1b[1;${x + 1}H\x1bH`).join('')}`
}
