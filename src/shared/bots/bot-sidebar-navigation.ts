/** A Bots sidebar row as bot navigation sees it: bot rows are stops, group rows are skipped. */
export type BotNavigationEntry = {
  kind: 'bot' | 'group'
  homeId: string
  hostId: string
}

/** The open workspace bot navigation starts from; a null host matches any host. */
export type ActiveBotHome = {
  homeId: string
  hostId: string | null
}

/**
 * The row index one keyboard step lands on, in sidebar order, wrapping at the ends like worktree
 * navigation. When no bot is open (or the active row is hidden), down enters at the first bot and
 * up at the last. Returns -1 when there is no bot row.
 */
export function resolveSteppedBotIndex(
  entries: readonly BotNavigationEntry[],
  active: ActiveBotHome | null,
  direction: 'up' | 'down'
): number {
  const botIndices: number[] = []
  entries.forEach((entry, index) => {
    if (entry.kind === 'bot') {
      botIndices.push(index)
    }
  })
  if (botIndices.length === 0) {
    return -1
  }
  // Why: the same folder id can exist on several hosts, so the active row must match its host too.
  const current =
    active === null
      ? -1
      : botIndices.findIndex((index) => {
          const entry = entries[index]!
          return (
            entry.homeId === active.homeId &&
            (active.hostId === null || entry.hostId === active.hostId)
          )
        })
  if (current === -1) {
    return (direction === 'down' ? botIndices[0] : botIndices.at(-1)) ?? -1
  }
  const step = direction === 'down' ? 1 : -1
  return botIndices[(current + step + botIndices.length) % botIndices.length] ?? -1
}
