import { browserPageDocLocationsEqual } from '../browser/workspaces/browser-page-doc-location'
import type {
  BrowserHistoryEntry,
  BrowserPageDocLocation
} from '../browser/workspaces/browser-workspace-types'
import type { WorkspaceDocHistoryEntry } from './workspace-doc-history'

export type BrowserHistoryRows = {
  browserUrlHistory: BrowserHistoryEntry[]
  workspaceDocHistory: WorkspaceDocHistoryEntry[]
}

export type BrowserHistoryRemovalScope =
  | { since: number }
  | { normalizedUrl: string }
  | { docLocation: BrowserPageDocLocation }

/** What a window took out of the history: visits up to `at` (or dated ahead of `now`), so later ones stay. */
export type BrowserHistoryRemoval = { id: string; at: number } & BrowserHistoryRemovalScope

/** The rows of one removal; its id keeps an Undo from reverting any other removal. */
export type RemovedBrowserHistory = BrowserHistoryRows & { removalId: string }

/** A removal or an Undo that the saved history and the other windows follow. */
export type BrowserHistoryEdit =
  | { removed: BrowserHistoryRemoval; removedUrls?: string[] }
  | { restored: RemovedBrowserHistory }

export type BrowserHistoryRequest =
  | BrowserHistoryEdit
  | { captured: RemovedBrowserHistory }
  | { imported: [normalizedUrl: string, lastVisitedAt: number][] }

export type BrowserHistoryRow = BrowserHistoryEntry | WorkspaceDocHistoryEntry

export function removalCoversTimestamp(
  removal: Pick<BrowserHistoryRemoval, 'at'> & { since: number },
  lastVisitedAt: number,
  now = Date.now()
): boolean {
  return lastVisitedAt >= removal.since && (lastVisitedAt <= removal.at || lastVisitedAt > now)
}

export function removalMatchesScope(
  removal: BrowserHistoryRemovalScope,
  row: BrowserHistoryRow
): boolean {
  if ('since' in removal) {
    return row.lastVisitedAt >= removal.since
  }
  return 'normalizedUrl' in removal
    ? 'normalizedUrl' in row && row.normalizedUrl === removal.normalizedUrl
    : 'docLocation' in row && browserPageDocLocationsEqual(row.docLocation, removal.docLocation)
}

export function removalCovers(
  removal: BrowserHistoryRemoval,
  row: BrowserHistoryRow,
  now = Date.now()
): boolean {
  if (row.lastVisitedAt > removal.at && row.lastVisitedAt <= now) {
    return false
  }
  return removalMatchesScope(removal, row)
}

export function filterBrowserHistory<T extends Partial<BrowserHistoryRows>>(
  history: T,
  keep: (row: BrowserHistoryRow) => boolean
): T {
  const { browserUrlHistory: urls, workspaceDocHistory: docs } = history
  return {
    ...history,
    ...(urls && { browserUrlHistory: urls.filter(keep) }),
    ...(docs && { workspaceDocHistory: docs.filter(keep) })
  }
}
