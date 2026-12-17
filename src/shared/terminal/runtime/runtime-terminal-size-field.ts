import type { RuntimeTerminalSize } from './runtime-terminal-contracts'

/** A pane's grid size as a terminal listing reports it: absent when the host has no live PTY to measure. */
export function sizeField(
  size: RuntimeTerminalSize | null | undefined
): { size: RuntimeTerminalSize } | Record<string, never> {
  return size ? { size } : {}
}
