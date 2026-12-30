// SerializeAddon’s relative cursor math can land one column short after a full-width wrap-pending row. Restore source cursor coordinates with absolute CUP.
// Compose DECSC and mouse-encoding state omitted by the serializer for callers that require them.

import {
  buildMouseEncodingRestoreSequence,
  readTerminalMouseEncoding
} from '../protocol/input-modes/terminal-mouse-encoding'
import { buildTabStopRestoreSequence } from './terminal-tab-stop-restore'

// SGR reset leaves OSC 8 active if the pane missed the link terminator.
export const CLOSE_OSC_LINK = '\x1b]8;;\x1b\\'

type SerializeCursorTerminal = {
  cols: number
  rows: number
  buffer: { active: { cursorX: number; cursorY: number } }
}

type ReprintCell = {
  getChars: () => string
  getWidth: () => number
  // Headless builds return bit flags, browser builds booleans.
  isInverse: () => number | boolean
  isFgPalette: () => number | boolean
  isFgRGB: () => number | boolean
  getFgColor: () => number
  isBgPalette: () => number | boolean
  isBgRGB: () => number | boolean
  getBgColor: () => number
}
type ReprintLine = { getCell: (x: number) => ReprintCell | undefined }

// Structural view of an xterm Terminal for reprinting the cursor row.
type SnapshotTerminal = SerializeCursorTerminal & {
  modes: { insertMode: boolean }
  buffer: {
    active: {
      type: string
      cursorX: number
      cursorY: number
      baseY: number
      getLine: (y: number) => ReprintLine | undefined
    }
    normal: { length: number }
  }
}

type SnapshotSerializeOptions = {
  onNormalBufferWrap?: (start: number, end: number, replacement: string, bounded: string) => void
  onAlternateBufferWrap?: (start: number, end: number, replacement: string, bounded: string) => void
  scrollback?: number
  range?: { start: number; end: number }
  excludeAltBuffer?: boolean
  excludeModes?: boolean
}

type SnapshotSerializer = {
  serialize(opts?: SnapshotSerializeOptions): string
  serializeCursorSave?(): string
  // Vendored addon internal: serializes rows of any buffer (the public range API reads only normal).
  _serializeBufferByRange?: (
    terminal: SnapshotTerminal,
    buffer: SnapshotTerminal['buffer']['active'],
    range: { start: number; end: number },
    excludeFinalCursorPosition: boolean
  ) => string
}

/** VT100 DECSC saved-cursor register (0-based, viewport-relative row). */
export type SavedCursorRegister = {
  x: number
  y: number
  originMode: boolean
  wraparoundMode: boolean
}

// DECSC is private and per buffer; _core.buffer exposes the active register (including alt), matching what a later DECRC reads.
type TerminalWithSavedCursorCore = SerializeCursorTerminal & {
  modes?: { originMode?: boolean; wraparoundMode?: boolean }
  _core?: {
    buffer?: {
      savedX?: number
      savedY?: number
      savedOriginMode?: boolean
      savedWraparoundMode?: boolean
      savedCurAttrData?: { fg: number; bg: number; extended?: { underlineColor: number } }
      ybase?: number
      scrollTop?: number
      scrollBottom?: number
    }
  }
}

/** Reads the source terminal's active-buffer DECSC register, or null when it
 *  is unavailable or indistinguishable from the never-saved default. */
export function readSavedCursorRegister(
  terminal: SerializeCursorTerminal
): SavedCursorRegister | null {
  const core = (terminal as TerminalWithSavedCursorCore)._core?.buffer
  if (
    typeof core?.savedX !== 'number' ||
    typeof core.savedY !== 'number' ||
    typeof core.ybase !== 'number'
  ) {
    return null
  }
  // Mirror DECRC’s ybase-relative top clamp. CUP cannot recreate wrap-pending savedX == cols, so clamp that too.
  const y = Math.min(Math.max(core.savedY - core.ybase, 0), terminal.rows - 1)
  const x = Math.min(Math.max(core.savedX, 0), terminal.cols - 1)
  const originMode = core.savedOriginMode === true
  const wraparoundMode = core.savedWraparoundMode !== false
  const pen = core.savedCurAttrData
  const defaultPen = !pen?.fg && !pen?.bg && !pen?.extended?.underlineColor
  if (x === 0 && y === 0 && !originMode && wraparoundMode && defaultPen) {
    return null
  }
  return { x, y, originMode, wraparoundMode }
}

export function serializeWithAbsoluteCursor(
  serializer: SnapshotSerializer,
  terminal: SnapshotTerminal,
  opts?: SnapshotSerializeOptions,
  savedCursor?: SavedCursorRegister | null,
  // Off for replays into a pane of unknown width: repainted cells would land on reflowed rows, and a
  // wider pane would have no tab stops past the captured width.
  {
    replaysAtCaptureWidth = true,
    flattenOutput = false
  }: { replaysAtCaptureWidth?: boolean; flattenOutput?: boolean } = {}
): string {
  const serialized = serializer.serialize(opts)
  // A blank screen can still have a nondefault saved cursor. Keep truly idle panes empty.
  if (serialized.length === 0 && (!savedCursor || !isFullSnapshot(opts, terminal))) {
    return serialized
  }
  // Why: the addon re-arms mouse tracking but not its encoding; restoring one without the other makes X10 reports.
  const mouseEncodingRestore = serializesModes(opts)
    ? buildMouseEncodingRestoreSequence(readTerminalMouseEncoding(terminal))
    : ''
  const restoresFullScreen = replaysAtCaptureWidth && isFullSnapshot(opts, terminal)
  const cursorRestore = buildAbsoluteCursorRestoreSequence(terminal, savedCursor, {
    cursorSave: savedCursor ? serializer.serializeCursorSave?.() : undefined,
    ...(restoresFullScreen && {
      pendingWrapRestore: (cupCursorY: number, pinOriginRow: boolean) =>
        buildPendingWrapRestore(serializer, terminal, cupCursorY, pinOriginRow)
    })
  })
  // Tab stops are set by moving the cursor, so they need the absolute cursor restore after them.
  const tabStopRestore =
    cursorRestore !== '' && restoresFullScreen ? buildTabStopRestoreSequence(terminal) : ''
  // Parked layouts otherwise keep the serializer's chain of per-cell strings alive.
  if (flattenOutput) {
    return [serialized, mouseEncodingRestore, tabStopRestore, cursorRestore].join('')
  }
  return `${serialized}${mouseEncodingRestore}${tabStopRestore}${cursorRestore}`
}

// The repaint writes the active cursor row and toggles insert mode, so a partial snapshot must not get it.
function isFullSnapshot(
  opts: SnapshotSerializeOptions | undefined,
  terminal: SnapshotTerminal
): boolean {
  return (
    opts?.range === undefined &&
    opts?.excludeModes !== true &&
    !(opts?.excludeAltBuffer === true && terminal.buffer.active.type === 'alternate')
  )
}

/** Live pen SGR and OSC 8 link, without cells. */
export function serializeCurrentPenState(
  serializer: SnapshotSerializer,
  _terminal?: { buffer: { normal: { length: number } } }
): string {
  // Fractional row 0.5 never hits an integer CircularList slot even after wrap; emits only live pen state.
  return serializer.serialize({
    range: { start: 0.5, end: 0.5 },
    excludeAltBuffer: true,
    excludeModes: true
  })
}

// A cursor move cannot set pending wrap; printing the edge cell again can (STA-16354).
function buildPendingWrapRestore(
  serializer: SnapshotSerializer,
  terminal: SnapshotTerminal,
  cupCursorY: number,
  pinOriginRow: boolean
): string | null {
  const buffer = terminal.buffer.active
  const row = buffer.baseY + buffer.cursorY
  const line = buffer.getLine(row)
  const edge = line?.getCell(terminal.cols - 1)
  if (!line || !edge) {
    return null
  }
  const penState = serializeCurrentPenState(serializer, terminal)
  let repaint: string
  if (edge.getChars() === '' && edge.getWidth() !== 0) {
    // An empty edge serializes to nothing, so print a blank that looks the same to arm the wrap.
    repaint = `${buildBlankEdgeRepaint(line, edge, terminal.cols, cupCursorY)}\x1b[0m${penState}`
  } else if (typeof serializer._serializeBufferByRange === 'function') {
    // Reprint the whole row so the edge cell keeps its exact style, link and width.
    const rowAnsi = serializer._serializeBufferByRange(
      terminal,
      buffer,
      { start: row, end: row },
      true
    )
    // Under origin mode with scrollTop > 0, xterm's CUF reapplies scrollTop to y; VPA pins y back to cupCursorY.
    const safeRowAnsi = pinOriginRow
      ? // oxlint-disable-next-line no-control-regex -- matches CSI CUF sequences emitted by SerializeAddon.
        rowAnsi.replace(/\x1b\[\d*C/g, `$&\x1b[${cupCursorY + 1}d`)
      : rowAnsi
    // The row serializer already restores the pen against the edge cell. Trailing escapes would stop a later combining mark from joining the edge, so emit them only for a styled pen or an open link.
    repaint = `\x1b[${cupCursorY + 1};1H\x1b[0m${safeRowAnsi}${penState === '' ? '' : `\x1b[0m${penState}`}`
  } else {
    return null
  }
  // Insert mode would shift old cells into skipped blanks; an open OSC 8 link would claim unlinked cells.
  const insertMode = terminal.modes.insertMode
  return `${insertMode ? '\x1b[4l' : ''}${CLOSE_OSC_LINK}${repaint}${insertMode ? '\x1b[4h' : ''}`
}

function buildBlankEdgeRepaint(
  line: ReprintLine,
  edge: ReprintCell,
  cols: number,
  cupCursorY: number
): string {
  const moveToEdge = `\x1b[${cupCursorY + 1};${cols}H`
  if (edge.isInverse()) {
    // Inverse shows the foreground as the blank's color; erasing cannot recreate that.
    return `${moveToEdge}\x1b[0;7${buildColorSgr(edge, 'fg')}${buildColorSgr(edge, 'bg')}m `
  }
  const background = `\x1b[0${buildColorSgr(edge, 'bg')}m`
  // EL 1 keeps a wrap-pending cursor, so a fully erased row is rebuilt exactly; otherwise the edge holds a space.
  return isUniformlyErasedRow(line, edge, cols)
    ? `${moveToEdge}${background} \x1b[1K`
    : `${moveToEdge}${background} `
}

function isUniformlyErasedRow(line: ReprintLine, edge: ReprintCell, cols: number): boolean {
  for (let x = 0; x < cols; x++) {
    const cell = line.getCell(x)
    if (
      !cell ||
      cell.getChars() !== '' ||
      cell.getWidth() !== 1 ||
      cell.isInverse() ||
      cell.isBgRGB() !== edge.isBgRGB() ||
      cell.isBgPalette() !== edge.isBgPalette() ||
      cell.getBgColor() !== edge.getBgColor()
    ) {
      return false
    }
  }
  return true
}

/** `;`-prefixed SGR params for one color of a cell, or '' for the default. */
function buildColorSgr(cell: ReprintCell, layer: 'fg' | 'bg'): string {
  const rgb = layer === 'fg' ? cell.isFgRGB() : cell.isBgRGB()
  const palette = layer === 'fg' ? cell.isFgPalette() : cell.isBgPalette()
  const color = layer === 'fg' ? cell.getFgColor() : cell.getBgColor()
  const base = layer === 'fg' ? 30 : 40
  if (rgb) {
    return `;${base + 8};2;${(color >> 16) & 0xff};${(color >> 8) & 0xff};${color & 0xff}`
  }
  if (!palette) {
    return ''
  }
  if (color < 8) {
    return `;${base + color}`
  }
  return color < 16 ? `;${base + 60 + color - 8}` : `;${base + 8};5;${color}`
}

function serializesModes(opts: unknown): boolean {
  return !(
    typeof opts === 'object' &&
    opts !== null &&
    'excludeModes' in opts &&
    opts.excludeModes === true
  )
}

// Replay the saved wrap mode before repainting the live edge.
function saveCursorSequence(
  saved: SavedCursorRegister,
  liveWrap: boolean,
  cursorSave = '\x1b7'
): string {
  const save = `\x1b[r\x1b[?6${saved.originMode ? 'h' : 'l'}\x1b[${saved.y + 1};${saved.x + 1}H${cursorSave}`
  return saved.wraparoundMode === liveWrap
    ? save
    : `\x1b[?7${saved.wraparoundMode ? 'h' : 'l'}${save}\x1b[?7${liveWrap ? 'h' : 'l'}`
}

/** Cursor state appended after serialized modes; safe to replay without the frame body. */
export function buildAbsoluteCursorRestoreSequence(
  terminal: SerializeCursorTerminal,
  savedCursor?: SavedCursorRegister | null,
  options: {
    restoreModesWithoutCursor?: boolean
    cursorSave?: string
    pendingWrapRestore?: (cupCursorY: number, pinOriginRow: boolean) => string | null
  } = {}
): string {
  const { cursorX, cursorY } = terminal.buffer.active
  const terminalWithCore = terminal as TerminalWithSavedCursorCore
  const buffer = terminalWithCore._core?.buffer
  const scrollTop = buffer?.scrollTop ?? 0
  const scrollBottom = buffer?.scrollBottom ?? terminal.rows - 1
  const originMode = terminalWithCore.modes?.originMode === true
  const cupCursorY = cursorY - (originMode ? scrollTop : 0)
  const cursorRowInView = cupCursorY >= 0 && cupCursorY < terminal.rows
  // Origin-mode CUP clamps to the margins, so a repaint outside them would hit another row.
  const cursorRowAddressable = originMode
    ? cursorY >= scrollTop && cursorY <= scrollBottom
    : cursorRowInView
  // Trailing DECSTBM/DECOM home the cursor, so a wrap-pending cursor (cursorX == cols) needs its edge repainted.
  const pendingWrapRestore =
    cursorX === terminal.cols && cursorRowAddressable
      ? (options.pendingWrapRestore?.(cupCursorY, originMode && scrollTop > 0) ?? null)
      : null
  // Never emit a CUP that clamps; a clamped wrap-pending cursor would overwrite the edge cell.
  const canRestoreCurrentCursor =
    pendingWrapRestore !== null || (cursorX >= 0 && cursorX < terminal.cols && cursorRowInView)
  if (!canRestoreCurrentCursor && options.restoreModesWithoutCursor !== true) {
    return ''
  }
  // Save against a full region so old margins cannot hide the row. The charset still uses the final state.
  const savedRestore = savedCursor
    ? saveCursorSequence(
        savedCursor,
        terminalWithCore.modes?.wraparoundMode !== false,
        options.cursorSave
      )
    : ''
  const mustRestoreModes = savedCursor != null || options.restoreModesWithoutCursor === true
  const scrollRegionRestore =
    mustRestoreModes && (scrollTop !== 0 || scrollBottom !== terminal.rows - 1)
      ? `\x1b[${scrollTop + 1};${scrollBottom + 1}r`
      : ''
  const originModeRestore = mustRestoreModes ? `\x1b[?6${originMode ? 'h' : 'l'}` : ''
  // DECOM makes CUP margin-relative; scrollback length does not change viewport coordinates.
  const currentCursorRestore =
    pendingWrapRestore ?? (canRestoreCurrentCursor ? `\x1b[${cupCursorY + 1};${cursorX + 1}H` : '')
  return `${savedRestore}${scrollRegionRestore}${originModeRestore}${currentCursorRestore}`
}
