import {
  nativeChatFileDeliverableRank,
  nativeChatFileLinkKind
} from '../../native-chat/file-access/file-link-kind'
import type { BotItemLinkView, BotItemWorkerState } from './bot-items'
import {
  botItemLinkRowsWithRecency,
  botItemWorkerState,
  type BotItemLinkRow
} from './bot-item-link-rows'

/** Rows an item page's Links section shows; the rest are behind "All N". */
const BOT_ITEM_LINK_PREVIEW = 5

export function botItemLinkPreview(rows: readonly BotItemLinkRow[]): BotItemLinkRow[] {
  return rows.slice(0, BOT_ITEM_LINK_PREVIEW)
}

/** Mobile order: live workers, optional promoted files, open/draft PRs, other links, settled workers. */
function importance(row: BotItemLinkRow, promoteFiles: boolean): number {
  if (row.kind === 'worker') {
    const state = botItemWorkerState(row.link.state)
    if (state === 'running') {
      return 0
    }
    return state === 'failed' ? 4 : 5
  }
  if (promoteFiles && row.kind === 'file') {
    return 1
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

/** An item's link rows for mobile: live workers, then non-worker links, then other workers, each tier newest first. */
export function botItemLinksByImportance(
  links: readonly BotItemLinkView[],
  options?: { promoteFiles?: boolean }
): BotItemLinkRow[] {
  if (links.length === 0) {
    return []
  }
  const promoteFiles = options?.promoteFiles === true
  const { rows, newestAt } = botItemLinkRowsWithRecency(links)
  // Ranked once, not per comparison: an item holds up to 1,000 links.
  const rank = new Map(rows.map((row) => [row.key, importance(row, promoteFiles)]))
  const at = (row: BotItemLinkRow): number => newestAt.get(row.key) ?? -1
  // Sort a fresh copy instead of toSorted for runtimes without it; JS sort is stable for grouped rows.
  return [...rows].sort((a, b) => {
    const rankDiff = (rank.get(a.key) ?? 5) - (rank.get(b.key) ?? 5)
    if (rankDiff !== 0) {
      return rankDiff
    }
    if (promoteFiles && a.kind === 'file' && b.kind === 'file') {
      const fileRankDiff =
        nativeChatFileDeliverableRank(nativeChatFileLinkKind(a.path, { pathKind: 'literal' })) -
        nativeChatFileDeliverableRank(nativeChatFileLinkKind(b.path, { pathKind: 'literal' }))
      if (fileRankDiff !== 0) {
        return fileRankDiff
      }
    }
    return at(b) - at(a)
  })
}

/** The list's order, but a worker that has finished goes last: with many links, the ones still
 *  moving and the PRs keep their place in view, and a finished worker is the first behind "+N".
 *  When `promoteFiles` is set (completed items), linked files lead so deliverables aren't buried. */
export function botItemLinkChipOrder(
  rows: readonly BotItemLinkRow[],
  options?: { promoteFiles?: boolean }
): BotItemLinkRow[] {
  const settled = (row: BotItemLinkRow): boolean =>
    row.kind === 'worker' && SETTLED_WORKER.has(row.link.state)
  if (!options?.promoteFiles) {
    return [...rows.filter((row) => !settled(row)), ...rows.filter(settled)]
  }
  const files = rows
    .filter((row): row is Extract<BotItemLinkRow, { kind: 'file' }> => row.kind === 'file')
    .sort(
      (a, b) =>
        nativeChatFileDeliverableRank(nativeChatFileLinkKind(a.path, { pathKind: 'literal' })) -
        nativeChatFileDeliverableRank(nativeChatFileLinkKind(b.path, { pathKind: 'literal' }))
    )
  const middle = rows.filter((row) => row.kind !== 'file' && !settled(row))
  const tail = rows.filter(settled)
  return [...files, ...middle, ...tail]
}

const SETTLED_WORKER: ReadonlySet<BotItemWorkerState> = new Set([
  'completed',
  'failed',
  'stopped',
  'missing'
])
