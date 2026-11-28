/** A pane's current PTY grid. */
export type RuntimeTerminalSize = {
  cols: number
  rows: number
}

/** A pane's grid size as a terminal listing reports it: absent when the host has no live PTY to measure. */
export function sizeField(
  size: { cols: number; rows: number } | null | undefined
): { size: RuntimeTerminalSize } | Record<string, never> {
  return size ? { size } : {}
}
