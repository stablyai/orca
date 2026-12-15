// SerializeAddon writes cells and modes but not HTS tab stops, so `tabs -4` or a TUI's own stops reverted to every 8 columns after a restore.

const DEFAULT_TAB_STOP_WIDTH = 8

/** Private xterm surface; optional because an xterm upgrade can move or drop it. */
type TerminalWithTabStopsCore = {
  readonly cols: number
  readonly rows: number
  options?: { tabStopWidth?: number }
  _core?: { buffer?: { tabs?: Record<number, boolean> } }
}

/** The active buffer's tab stops as TBC + HTS, or '' when they are xterm's defaults or unreadable.
 *  Moves the cursor, so callers must restore it afterwards. */
export function buildTabStopRestoreSequence(terminal: TerminalWithTabStopsCore): string {
  const tabs = terminal._core?.buffer?.tabs
  if (!tabs || typeof tabs !== 'object') {
    return ''
  }
  const stops = Object.keys(tabs)
    .filter((key) => tabs[Number(key)] === true)
    .map(Number)
    .filter((x) => Number.isInteger(x) && x >= 0 && x < terminal.cols)
    .sort((a, b) => a - b)
  const width = terminal.options?.tabStopWidth ?? DEFAULT_TAB_STOP_WIDTH
  const defaultCount = Math.ceil(terminal.cols / width)
  if (stops.length === defaultCount && stops.every((x, index) => x === index * width)) {
    return ''
  }
  // Only the column matters for HTS; row 1 stays addressable under any margins or origin mode.
  return `\x1b[3g${stops.map((x) => `\x1b[1;${x + 1}H\x1bH`).join('')}`
}
