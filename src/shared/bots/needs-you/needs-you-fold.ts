// Which Needs you rows show: approvals first and never hidden, then the first five, then a footer.
import { shownRowCount, visibleWithOverflow } from '../../list-overflow'

export const NEEDS_YOU_CAP = 5

export type NeedsYouFold<Row> = {
  /** Every row, approvals first, else in the order given. */
  ordered: Row[]
  /** Keys of the rows shown, in order. */
  visible: string[]
  /** Rows behind the footer; 0 shows no footer. */
  hidden: number
  /** More rows than the cap would hide, so a footer can fold them, open or not. */
  folds: boolean
}

export function needsYouFold<Row extends { key: string; approval: boolean }>(
  rows: readonly Row[],
  {
    expanded,
    focusedKey,
    showAll = false
  }: {
    expanded: boolean
    focusedKey: string | null
    /** Every row, with no footer: offline, the footer is off with the rest of the panel. */
    showAll?: boolean
  }
): NeedsYouFold<Row> {
  const approvals = rows.filter((row) => row.approval)
  const ordered = [...approvals, ...rows.filter((row) => !row.approval)]
  const shown = Math.max(NEEDS_YOU_CAP, approvals.length)
  const folds = !showAll && shownRowCount(ordered.length, shown) < ordered.length
  // A row holding keyboard focus stays, so a row sorting above it never hides the control in use.
  const page = visibleWithOverflow(
    ordered,
    folds && !expanded ? shown : ordered.length,
    (row) => row.key === focusedKey
  )
  return { ordered, visible: page.visible.map((row) => row.key), hidden: page.hiddenCount, folds }
}
