import type { BotItemLinkView, BotItemWorkerState } from './bot-items'
import {
  BOT_ITEM_LINK_ROWS,
  botItemLinkPage,
  botItemLinkRows,
  botItemLinkRowsWithRecency,
  botItemWorkerState,
  type BotItemLinkRow
} from './bot-item-link-rows'

/** Rows an item page's Links section shows; the rest are behind "Show all N". */
export const BOT_ITEM_LINK_PREVIEW = 5

export function botItemLinkPreview(rows: readonly BotItemLinkRow[]): BotItemLinkRow[] {
  return rows.slice(0, BOT_ITEM_LINK_PREVIEW)
}

/** Running workers, failed workers, open or draft PRs, then the remaining links. */
function importance(row: BotItemLinkRow): number {
  if (row.kind === 'worker') {
    const state = botItemWorkerState(row.link.state)
    if (state === 'running') {
      return 0
    }
    if (state === 'failed') {
      return 1
    }
  }
  if (
    row.kind === 'github' &&
    row.type === 'pr' &&
    (row.state === 'open' || row.state === 'draft')
  ) {
    return 2
  }
  return 3
}

/** An item's link rows most important first, each tier newest first (by its newest link). */
export function botItemLinksByImportance(links: readonly BotItemLinkView[]): BotItemLinkRow[] {
  if (links.length === 0) {
    return []
  }
  const { rows, newestAt } = botItemLinkRowsWithRecency(links)
  // Ranked once, not per comparison: an item holds up to 1,000 links.
  const rank = new Map(rows.map((row) => [row.key, importance(row)]))
  const at = (row: BotItemLinkRow): number => newestAt.get(row.key) ?? -1
  // Sort a fresh copy instead of toSorted for runtimes without it; JS sort is stable for grouped rows.
  return [...rows].sort((a, b) => (rank.get(a.key) ?? 3) - (rank.get(b.key) ?? 3) || at(b) - at(a))
}

/** The item page's first rows: running and failed workers and open PRs, then the list's own order
 *  (grouped, or newest first past one page) with a finished worker after every other link. */
export function botItemLinkPagePreview(links: readonly BotItemLinkView[]): BotItemLinkRow[] {
  const all = botItemLinkRows(links)
  const tiers = new Map(all.map((row) => [row.key, importance(row)]))
  const tier = (row: BotItemLinkRow): number => tiers.get(row.key) ?? 3
  const first = all.filter((row) => tier(row) < 3).sort((a, b) => tier(a) - tier(b))
  const rest = (
    all.length > BOT_ITEM_LINK_ROWS ? botItemLinkPage(links, BOT_ITEM_LINK_ROWS).rows : all
  ).filter((row) => tier(row) === 3)
  const finished = (row: BotItemLinkRow): boolean =>
    row.kind === 'worker' && FINISHED_WORKER.has(row.link.state)
  return [...first, ...rest.filter((row) => !finished(row)), ...rest.filter(finished)].slice(
    0,
    BOT_ITEM_LINK_PREVIEW
  )
}

const FINISHED_WORKER: ReadonlySet<BotItemWorkerState> = new Set([
  'completed',
  'stopped',
  'missing'
])
