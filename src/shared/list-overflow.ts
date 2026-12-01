// One rule for every "Show N more" list on desktop and phone: a collapse never hides exactly one row.

/** How many of `total` rows show under `limit`; when only one would hide, it shows instead. */
export function shownRowCount(total: number, limit: number): number {
  return total === limit + 1 ? total : Math.max(0, Math.min(total, limit))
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
