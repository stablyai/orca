// Which Needs you rows show: approvals first and never hidden, then the rest up to a limit, then a footer.
import { shownRowCount, visibleWithOverflow } from '../../list-overflow'

export const NEEDS_YOU_CAP = 5

export type NeedsYouFold<Row> = {
  /** Every row, approvals first, else in the order given. */
  ordered: Row[]
  /** Keys of the rows shown, in order. */
  visible: string[]
  /** Rows behind the footer; 0 shows no footer. */
  hidden: number
  /** More rows show than at first, so the footer can fold them back. */
  stepped: boolean
}

export function needsYouFold<Row extends { key: string; approval: boolean }>(
  rows: readonly Row[],
  {
    limit,
    focusedKey,
    showAll = false
  }: {
    limit: number
    focusedKey: string | null
    /** Every row, with no footer: offline, the footer is off with the rest of the panel. */
    showAll?: boolean
  }
): NeedsYouFold<Row> {
  const approvals = rows.filter((row) => row.approval)
  const ordered = [...approvals, ...rows.filter((row) => !row.approval)]
  const first = Math.max(NEEDS_YOU_CAP, approvals.length)
  const shown = shownRowCount(ordered.length, Math.max(limit, first))
  // A row holding keyboard focus stays, so a row sorting above it never hides the control in use.
  const page = visibleWithOverflow(
    ordered,
    showAll ? ordered.length : shown,
    (row) => row.key === focusedKey
  )
  return {
    ordered,
    visible: page.visible.map((row) => row.key),
    hidden: page.hiddenCount,
    stepped: !showAll && shown > shownRowCount(ordered.length, first)
  }
}
