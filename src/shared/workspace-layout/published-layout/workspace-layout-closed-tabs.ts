import type { LayoutClosedTab } from '../workspace-layout-model'
import { diffRecordMaps } from './record-map-diff'
import type {
  PublishedWorkspaceFields,
  WorkspaceLayoutRecordChanges
} from './workspace-layout-record-types'

export type ClosedTerminalTabChanges = NonNullable<
  WorkspaceLayoutRecordChanges['closedTerminalTabs']
>

const sameClose = (left: LayoutClosedTab, right: LayoutClosedTab): boolean =>
  left.closedAt === right.closedAt && left.reason === right.reason

export function diffClosedTerminalTabs(
  before: Record<string, LayoutClosedTab> | undefined,
  after: Record<string, LayoutClosedTab> | undefined
): ClosedTerminalTabChanges | undefined {
  return diffRecordMaps(before, after, sameClose, (tabId, record) => ({ tabId, ...record }))
}

export function applyWorkspaceFieldsWithCloses(
  before: PublishedWorkspaceFields,
  change: WorkspaceLayoutRecordChanges
): PublishedWorkspaceFields {
  const workspace = change.workspace ?? before
  if (!change.closedTerminalTabs) {
    return change.workspace && before.closedTerminalTabs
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
