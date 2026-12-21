// One rule for "Show more" collapses on desktop and phone: never collapse to hide too few rows or lines.

/** How many of `total` rows show under `limit`; when fewer than `minHidden` would hide, all show. */
export function shownRowCount(total: number, limit: number, minHidden = 2): number {
  const count = Math.max(0, total)
  const cap = Math.max(0, limit)
  return count - cap < Math.max(1, minHidden) ? count : cap
}

const FLOAT_EPSILON = 1e-6

/** Whether text of `fullHeight` collapses to `clampedHeight`: only when hidden height is at least `minHiddenLines` line-heights. */
export function textCollapses(
  fullHeight: number,
  clampedHeight: number,
  lineHeight: number,
  minHiddenLines = 3,
  tolerancePx = 0
): boolean {
  if (!(lineHeight > 0) || fullHeight <= clampedHeight) {
    return false
  }
  const visibleLines = Math.max(0, clampedHeight) / lineHeight
  const totalLines = (fullHeight + Math.max(0, tolerancePx)) / lineHeight + FLOAT_EPSILON
  return shownRowCount(totalLines, visibleLines, minHiddenLines) < totalLines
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
