import type { TerminalTab } from '../terminal-tab-types'

export type NumberedTerminal = Pick<TerminalTab, 'defaultTitle' | 'title'>

export function terminalOrdinalOf(tab: NumberedTerminal): number | null {
  const match = /^Terminal (\d+)$/.exec(tab.defaultTitle ?? tab.title)
  return match ? Number(match[1]) : null
}

/** The lowest free "Terminal N", so a fresh terminal is "Terminal 1" again after older tabs close. */
export function getNextTerminalOrdinal(
  tabs: readonly NumberedTerminal[],
  alsoUsed: readonly number[] = []
): number {
  const usedOrdinals = new Set<number | null>(alsoUsed)
  for (const tab of tabs) {
    usedOrdinals.add(terminalOrdinalOf(tab))
  }
  let nextOrdinal = 1
  while (usedOrdinals.has(nextOrdinal)) {
    nextOrdinal += 1
  }
  return nextOrdinal
}
