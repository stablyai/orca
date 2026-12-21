// One rule for "Show more" collapses on desktop and phone: never collapse to hide too few rows or lines.

/** How many of `total` rows show under `limit`; when fewer than `minHidden` would hide, all show. */
export function shownRowCount(total: number, limit: number, minHidden = 2): number {
  const count = Math.max(0, total)
  const cap = Math.max(0, limit)
  return count - cap < Math.max(1, minHidden) ? count : cap
}

/** Whether text of `totalLines` collapses under `limit` lines (only when at least `minHidden` lines hide). */
export function textCollapses(totalLines: number, limit = 3, minHidden = 3): boolean {
  return shownRowCount(totalLines, limit, minHidden) < Math.max(0, totalLines)
}

/** A list cut to `limit` (rows `keep` picks stay past it), and how many rows its "Show N more"
 *  stands for: never 1, since that row shows instead. */
export function visibleWithOverflow<T>(
  items: readonly T[],
  limit: number,
  keep?: (item: T) => boolean
): { visible: T[]; hiddenCount: number } {
  const visible = keep
    ? items.filter((item, index) => index < limit || keep(item))
    : items.slice(0, Math.max(0, limit))
  return visible.length === items.length - 1
    ? { visible: [...items], hiddenCount: 0 }
    : { visible, hiddenCount: items.length - visible.length }
}
