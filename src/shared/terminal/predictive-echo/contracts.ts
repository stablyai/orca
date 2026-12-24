export type PredictiveEchoMode = 'auto' | 'always' | 'off'

export type PredictiveEchoStyle = 'underline' | 'dim' | 'none'

export type TerminalBufferKind = 'normal' | 'alternate'

export type MutableGridCell = {
  char: string
  width: number
  dim: boolean
}

export type TerminalGridLine = {
  readonly isWrapped: boolean
  readonly length: number
  /** Populate `out` from one underlying cell lookup; returns false if `col` is out of range. */
  readCell(col: number, out: MutableGridCell): boolean
}

export type TerminalGridSnapshot = {
  readonly cols: number
  readonly rows: number
  readonly bufferType: TerminalBufferKind
  readonly baseY: number
  readonly viewportY: number
  readonly cursorX: number
  readonly cursorY: number
  readonly showCursor: boolean
  getLine(absoluteRow: number): TerminalGridLine | null
}

export type PredictedCellKind = 'char' | 'erase'

export type PredictedCell = {
  readonly row: number
  readonly col: number
  readonly char: string
  readonly kind: PredictedCellKind
}

export type PredictiveEchoOverlayState = {
  readonly visible: boolean
  readonly style: PredictiveEchoStyle
  readonly cells: readonly PredictedCell[]
  readonly cursorRow: number
  readonly cursorCol: number
  /** Increments only when visible content or cursor changes so renderers can skip no-ops. */
  readonly revision: number
}

export type PredictiveEchoEngineOptions = {
  mode?: PredictiveEchoMode
  style?: PredictiveEchoStyle
  excludePrograms?: readonly string[]
  enterRttMs?: number
  exitRttMs?: number
  singleKeyGlitchMs?: number
}

export type PredictiveInputEvent = {
  readonly data: string
  readonly now: number
  readonly inputSeq?: number | null
}
