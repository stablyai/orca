import type { PublishedClosedTab, PublishedTab } from './workspace-layout-published'
import { diffRecordMaps } from './record-map-diff'
import type {
  PublishedWorkspaceFields,
  WorkspaceLayoutRecordChanges
} from './workspace-layout-record-types'

export type ClosedTerminalTabChanges = NonNullable<
  WorkspaceLayoutRecordChanges['closedTerminalTabs']
>

export function markLiveClosedTerminalTabs(
  tabs: readonly PublishedTab[],
  records: Record<string, PublishedClosedTab> | undefined
): Record<string, PublishedClosedTab> | undefined {
  if (!records) {
    return undefined
  }
  let marked = records
  for (const { entityId } of tabs) {
    const close = Object.hasOwn(records, entityId) ? records[entityId] : undefined
    if (close && !close.liveInLayout) {
      if (marked === records) {
        marked = { ...records }
      }
      marked[entityId] = { ...close, liveInLayout: true }
    }
  }
  return marked
}

const sameClose = (left: PublishedClosedTab, right: PublishedClosedTab): boolean =>
  left.closedAt === right.closedAt &&
  left.reason === right.reason &&
  left.liveInLayout === right.liveInLayout

export function diffClosedTerminalTabs(
  before: Record<string, PublishedClosedTab> | undefined,
  after: Record<string, PublishedClosedTab> | undefined
): ClosedTerminalTabChanges | undefined {
  return diffRecordMaps(before, after, sameClose, (tabId, record) => ({ tabId, ...record }))
}

export function applyWorkspaceFieldsWithCloses(
  before: PublishedWorkspaceFields,
  change: WorkspaceLayoutRecordChanges
): PublishedWorkspaceFields {
  const workspace = change.workspace ?? before
  if (!change.closedTerminalTabs) {
    return change.workspace && !change.workspace.closedTerminalTabs && before.closedTerminalTabs
      ? { ...workspace, closedTerminalTabs: before.closedTerminalTabs }
      : workspace
  }
  const { set = [], removed = [] } = change.closedTerminalTabs
  const { closedTerminalTabs: _, ...fields } = workspace
  const next = {
    ...before.closedTerminalTabs,
    ...Object.fromEntries(set.map(({ tabId, ...record }) => [tabId, record]))
  }
  for (const id of removed) {
    delete next[id]
  }
  return Object.keys(next).length ? { ...fields, closedTerminalTabs: next } : fields
}
