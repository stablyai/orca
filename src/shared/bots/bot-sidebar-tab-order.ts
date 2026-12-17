export type BotSidebarOrderedEntry = {
  id: string
  sidebarOrder?: number
  /** False when the entry's host is offline and cannot persist rank updates. */
  writable?: boolean
}

function isNonNegativeInt(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function hasStrictlyIncreasingRanks(entries: readonly BotSidebarOrderedEntry[]): boolean {
  let previous = -1
  for (const entry of entries) {
    if (!isNonNegativeInt(entry.sidebarOrder) || entry.sidebarOrder <= previous) {
      return false
    }
    previous = entry.sidebarOrder
  }
  return true
}

/**
 * Maps a reordered subset of visible entry IDs back onto the global slots those entries occupied.
 * Preserves non-writable (offline host) hidden entries' saved ranks and allocates writable rows around them.
 */
export function mapFilteredOrderToGlobalUpdates(
  allEntries: readonly BotSidebarOrderedEntry[],
  reorderedVisibleIds: readonly string[]
): { id: string; sidebarOrder: number }[] {
  const visibleSet = new Set(reorderedVisibleIds)
  if (visibleSet.size === 0 || visibleSet.size !== reorderedVisibleIds.length) {
    return []
  }
  const visibleSlots: number[] = []
  for (let index = 0; index < allEntries.length; index += 1) {
    if (visibleSet.has(allEntries[index]!.id)) {
      visibleSlots.push(index)
    }
  }
  if (visibleSlots.length !== reorderedVisibleIds.length) {
    return []
  }
  const entryById = new Map(allEntries.map((entry) => [entry.id, entry]))
  const finalEntries = allEntries.slice()
  for (let i = 0; i < visibleSlots.length; i += 1) {
    const entry = entryById.get(reorderedVisibleIds[i]!)
    if (!entry) {
      return []
    }
    finalEntries[visibleSlots[i]!] = entry
  }

  // Fast path: existing global ranks are already strictly increasing, so swapping visible items
  // directly onto their existing slot ranks leaves every hidden row (online or offline) untouched.
  if (hasStrictlyIncreasingRanks(allEntries)) {
    const updates: { id: string; sidebarOrder: number }[] = []
    for (const slot of visibleSlots) {
      const entry = finalEntries[slot]!
      const targetOrder = allEntries[slot]!.sidebarOrder!
      if (entry.writable !== false && entry.sidebarOrder !== targetOrder) {
        updates.push({ id: entry.id, sidebarOrder: targetOrder })
      }
    }
    return updates
  }

  // General path: treat non-writable entries with valid saved ranks as immovable anchors,
  // and allocate strictly increasing non-negative integer ranks for writable entries around them.
  const anchors: { index: number; rank: number }[] = []
  for (let index = 0; index < finalEntries.length; index += 1) {
    const entry = finalEntries[index]!
    if (entry.writable === false && isNonNegativeInt(entry.sidebarOrder)) {
      anchors.push({ index, rank: entry.sidebarOrder })
    }
  }

  const targetRanks = Array.from<number>({ length: finalEntries.length })
  if (anchors.length === 0) {
    for (let index = 0; index < finalEntries.length; index += 1) {
      targetRanks[index] = index
    }
  } else {
    for (const anchor of anchors) {
      targetRanks[anchor.index] = anchor.rank
    }
    const assignSegment = (
      startIndex: number,
      endIndex: number,
      minRank: number,
      maxRank: number | null
    ): void => {
      const count = endIndex - startIndex
      if (count <= 0) {
        return
      }
      // Prefer placing entries right at the bottom of the allowed integer range [minRank, maxRank].
      const startRank =
        maxRank !== null && minRank + count - 1 > maxRank
          ? Math.max(0, maxRank - count + 1)
          : minRank
      for (let offset = 0; offset < count; offset += 1) {
        const candidate = startRank + offset
        targetRanks[startIndex + offset] =
          maxRank !== null ? Math.min(candidate, maxRank) : candidate
      }
    }

    let cursor = 0
    let minRank = 0
    for (const anchor of anchors) {
      assignSegment(cursor, anchor.index, minRank, anchor.rank > 0 ? anchor.rank - 1 : 0)
      cursor = anchor.index + 1
      minRank = anchor.rank + 1
    }
    assignSegment(cursor, finalEntries.length, minRank, null)
  }

  const updates: { id: string; sidebarOrder: number }[] = []
  for (let index = 0; index < finalEntries.length; index += 1) {
    const entry = finalEntries[index]!
    if (entry.writable === false) {
      continue
    }
    const targetOrder = targetRanks[index]!
    if (entry.sidebarOrder !== targetOrder) {
      updates.push({ id: entry.id, sidebarOrder: targetOrder })
    }
  }
  return updates
}
