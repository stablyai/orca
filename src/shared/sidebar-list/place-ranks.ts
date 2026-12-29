export type RankedRow = { readonly id: string; readonly rank?: number }

/**
 * The rank changes that put the rows of `order` into the places they hold among `every` row, which
 * is in saved order. A row takes the rank of its new place. Only where that rank is missing or
 * already used does it, and what then follows too closely, get the next free one.
 */
export function placeRanks(
  every: readonly RankedRow[],
  order: readonly string[]
): { id: string; rank: number }[] {
  const ranks = new Map(every.map(({ id, rank }) => [id, rank]))
  const moving = order.filter((id) => ranks.has(id))
  const shown = new Set(moving)
  const changes: { id: string; rank: number }[] = []
  let next = 0
  let last = -Infinity
  let lastStays = true
  for (const place of every) {
    const id = shown.has(place.id) ? moving[next++]! : place.id
    const slot = place.rank ?? -1
    const stays: boolean = id === place.id && (slot > last || (lastStays && slot === last))
    const rank = stays || (slot > last && slot >= 0) ? slot : Math.max(last, -1) + 1
    if (!stays && rank !== ranks.get(id)) {
      changes.push({ id, rank })
    }
    last = rank
    lastStays = stays
  }
  return changes
}
