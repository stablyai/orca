const PROBE_SEQUENCES = ['\x1b[?2004h', '\x1b[?1034h', '\x1b]133;A\x07'] as const
// The renderer cannot corroborate prompt start with a native line-discipline probe.
const INPUT_READY = ['\x1b[?2004h', '\x1b]133;B\x07', '\x1b]133;B\x1b\\']
const INPUT_ENDED = ['\x1b[?2004l', '\x1b]133;C\x07', '\x1b]133;C\x1b\\']
const PROBE_TAIL = Math.max(...PROBE_SEQUENCES.map((value) => value.length)) - 1
const INPUT_TAIL = Math.max(...[...INPUT_READY, ...INPUT_ENDED].map((value) => value.length)) - 1

export type LineEditorReadyOutputScanState = {
  tail: string
  inputReady?: boolean
}

export function createLineEditorReadyOutputScanState(): LineEditorReadyOutputScanState {
  return { tail: '' }
}

export function scanForLineEditorReadyOutput(
  state: LineEditorReadyOutputScanState,
  data: string,
  mode: 'probe' | 'input' = 'probe'
): boolean {
  const combined = state.tail + data
  if (mode === 'probe') {
    state.tail = combined.slice(-PROBE_TAIL)
    return PROBE_SEQUENCES.some((sequence) => combined.includes(sequence))
  }
  state.tail = combined.slice(-INPUT_TAIL)
  const ready = Math.max(...INPUT_READY.map((sequence) => combined.lastIndexOf(sequence)))
  const ended = Math.max(...INPUT_ENDED.map((sequence) => combined.lastIndexOf(sequence)))
  if (ready !== ended) {
    state.inputReady = ready > ended
  }
  return state.inputReady === true
}
