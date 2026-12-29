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

/** What a window took out of the history: visits up to `at`, so later ones stay. */
export type BrowserHistoryRemoval = { at: number } & (
  | { since: number }
  | { normalizedUrl: string }
  | { docLocation: BrowserPageDocLocation }
)

/** A removal or an Undo that the saved history and the other windows follow. */
export type BrowserHistoryEdit =
  | { removed: BrowserHistoryRemoval }
  | { restored: BrowserHistoryRows }

type HistoryRow = BrowserHistoryEntry | WorkspaceDocHistoryEntry

export function removalCovers(removal: BrowserHistoryRemoval, row: HistoryRow): boolean {
  if (row.lastVisitedAt > removal.at) {
    return false
  }
  if ('since' in removal) {
    return row.lastVisitedAt >= removal.since
  }
  return 'normalizedUrl' in removal
    ? 'normalizedUrl' in row && row.normalizedUrl === removal.normalizedUrl
    : 'docLocation' in row && browserPageDocLocationsEqual(row.docLocation, removal.docLocation)
}

export function filterBrowserHistory<T extends Partial<BrowserHistoryRows>>(
  history: T,
  keep: (row: HistoryRow) => boolean
): T {
  const { browserUrlHistory: urls, workspaceDocHistory: docs } = history
  return {
    ...history,
    ...(urls && { browserUrlHistory: urls.filter(keep) }),
    ...(docs && { workspaceDocHistory: docs.filter(keep) })
  }
}
