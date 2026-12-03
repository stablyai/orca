// Publish changes as keyed records; splitting/joining preserves every field so additive wire fields pass through unchanged (E1).

import { ownedEditorFileId } from '../../workspace-session/workspace-session-pane-ownership'
import type { EditorDraft } from '../persistence/workspace-layout-beside'
import { stableJson } from '../persistence/workspace-layout-load-report'
import type { PublishedTab, PublishedWorkspaceLayout } from './workspace-layout-published'
import type {
  LayoutRecordChanges,
  PublishedEditorDraftRecord,
  PublishedLayoutRecords,
  PublishedPaneBinding,
  PublishedPaneTree,
  PublishedRecordKind,
  PublishedRecordKinds,
  PublishedTabRow,
  PublishedWorkspaceFields,
  WorkspaceLayoutRecordChange,
  WorkspaceLayoutRecordChanges
} from './workspace-layout-record-types'

export type {
  LayoutRecordChanges,
  PublishedEditorDraftRecord,
  PublishedLayoutRecords,
  PublishedPaneBinding,
  PublishedPaneTree,
  PublishedTabRow,
  PublishedTreePane,
  PublishedWorkspaceFields,
  WorkspaceLayoutRecordChange,
  WorkspaceLayoutRecordChanges
} from './workspace-layout-record-types'

const RECORD_KEYS: {
  [Kind in PublishedRecordKind]: (record: PublishedRecordKinds[Kind]) => string
} = {
  tabs: (row) => row.id,
  paneTrees: (tree) => tree.tabId,
  bindings: (binding) => binding.leafId,
  // Path and owner, whatever the reader's build: a frame's order names records by these keys.
  editorFiles: (file) => ownedEditorFileId(file.filePath, '', file.runtimeEnvironmentId),
  editorDrafts: (draft) => draft.key,
  browserTabs: (tab) => tab.id
}

export function splitPublishedLayout(layout: PublishedWorkspaceLayout): PublishedLayoutRecords {
  const { tabs, editorFiles, editorDrafts: draftMap, browserTabs, ...workspace } = layout
  const editorDrafts: PublishedEditorDraftRecord[] = Object.entries(draftMap ?? {}).map(
    ([key, draft]) => ({ key, ...draft })
  )
  const rows: PublishedTabRow[] = []
  const paneTrees: PublishedPaneTree[] = []
  const bindings: PublishedPaneBinding[] = []
  for (const tab of tabs) {
    const { terminal, ...row } = tab
    if (!terminal) {
      rows.push(row)
      continue
    }
    const { root, panes, chatLeafId, ...creation } = terminal
    rows.push({ ...row, terminal: creation })
    paneTrees.push({
      tabId: tab.id,
      root,
      ...(chatLeafId !== undefined ? { chatLeafId } : {}),
      panes: panes.map(
        ({ ptyId, ptyGeneration, status, statusReason, resumeOutcome, launchStatus, ...pane }) => {
          if (
            ptyId !== undefined ||
            ptyGeneration !== undefined ||
            status !== undefined ||
            statusReason !== undefined ||
            resumeOutcome !== undefined ||
            launchStatus !== undefined
          ) {
            bindings.push({
              leafId: pane.leafId,
              ...(ptyId !== undefined ? { ptyId } : {}),
              ...(ptyGeneration !== undefined ? { ptyGeneration } : {}),
              ...(status !== undefined ? { status } : {}),
              ...(statusReason !== undefined ? { statusReason } : {}),
              ...(resumeOutcome !== undefined ? { resumeOutcome } : {}),
              ...(launchStatus !== undefined ? { launchStatus } : {})
            })
          }
          return pane
        }
      )
    })
  }
  return { workspace, tabs: rows, paneTrees, bindings, editorFiles, editorDrafts, browserTabs }
}

/** Throws when a terminal tab's row has no pane tree: the records are not one layout. */
export function joinPublishedLayout(records: PublishedLayoutRecords): PublishedWorkspaceLayout {
  const trees = new Map(records.paneTrees.map((tree) => [tree.tabId, tree]))
  const bindings = new Map(records.bindings.map((binding) => [binding.leafId, binding]))
  const tabs = records.tabs.map((row): PublishedTab => {
    const { terminal, ...rest } = row
    if (!terminal) {
      return rest
    }
    const tree = trees.get(row.id)
    if (!tree) {
      throw new Error(`layout records: terminal tab ${row.id} has no pane tree`)
    }
    const { tabId: _tabId, panes, ...treeFields } = tree
    return {
      ...rest,
      terminal: {
        ...terminal,
        ...treeFields,
        panes: panes.map((pane) => {
          const binding = bindings.get(pane.leafId)
          if (!binding) {
            return pane
          }
          const { leafId: _leafId, ...bound } = binding
          return { ...pane, ...bound }
        })
      }
    }
  })
  const editorDrafts =
    records.editorDrafts.length > 0
      ? Object.fromEntries(
          records.editorDrafts.map(({ key, ...draft }): [string, EditorDraft] => [key, draft])
        )
      : undefined
  return {
    ...records.workspace,
    tabs,
    editorFiles: records.editorFiles,
    ...(editorDrafts ? { editorDrafts } : {}),
    browserTabs: records.browserTabs
  }
}

type IndexedKind<T> = { order: string[]; byKey: Map<string, { record: T; json: string }> }

/** Index each record’s JSON for later diffs. */
export type IndexedLayoutRecords = {
  workspaceJson: string
  workspace: PublishedWorkspaceFields
} & {
  [Kind in PublishedRecordKind]: IndexedKind<PublishedRecordKinds[Kind]>
}

function indexKind<T>(records: T[], keyOf: (record: T) => string): IndexedKind<T> | null {
  const order: string[] = []
  const byKey = new Map<string, { record: T; json: string }>()
  for (const record of records) {
    const key = keyOf(record)
    const json = stableJson(record)
    const seen = byKey.get(key)
    // A tab in multiple groups can repeat an identical row; conflicting records cannot share a key.
    if (seen && seen.json !== json) {
      return null
    }
    byKey.set(key, { record, json })
    order.push(key)
  }
  return { order, byKey }
}

/** Null when two different records share a key: that layout only goes whole. */
export function indexPublishedLayout(
  layout: PublishedWorkspaceLayout
): IndexedLayoutRecords | null {
  const records = splitPublishedLayout(layout)
  const tabs = indexKind(records.tabs, RECORD_KEYS.tabs)
  const paneTrees = indexKind(records.paneTrees, RECORD_KEYS.paneTrees)
  const bindings = indexKind(records.bindings, RECORD_KEYS.bindings)
  const editorFiles = indexKind(records.editorFiles, RECORD_KEYS.editorFiles)
  const editorDrafts = indexKind(records.editorDrafts, RECORD_KEYS.editorDrafts)
  const browserTabs = indexKind(records.browserTabs, RECORD_KEYS.browserTabs)
  if (!tabs || !paneTrees || !bindings || !editorFiles || !editorDrafts || !browserTabs) {
    return null
  }
  return {
    workspaceJson: stableJson(records.workspace),
    workspace: records.workspace,
    tabs,
    paneTrees,
    bindings,
    editorFiles,
    editorDrafts,
    browserTabs
  }
}

const sameOrder = (a: string[], b: string[]) =>
  a.length === b.length && a.every((key, index) => key === b[index])

function diffKind<T>(
  before: IndexedKind<T>,
  after: IndexedKind<T>,
  ordered: boolean
): LayoutRecordChanges<T> | undefined {
  const set: T[] = []
  for (const [key, entry] of after.byKey) {
    if (before.byKey.get(key)?.json !== entry.json) {
      set.push(entry.record)
    }
  }
  const removed = [...before.byKey.keys()].filter((key) => !after.byKey.has(key))
  const order = ordered && !sameOrder(before.order, after.order) ? after.order : undefined
  if (set.length === 0 && removed.length === 0 && !order) {
    return undefined
  }
  return {
    ...(set.length > 0 ? { set } : {}),
    ...(removed.length > 0 ? { removed } : {}),
    ...(order ? { order } : {})
  }
}

export function diffPublishedLayouts(
  key: string,
  before: IndexedLayoutRecords | null,
  after: IndexedLayoutRecords | null,
  layout: PublishedWorkspaceLayout
): WorkspaceLayoutRecordChange | null {
  if (!before || !after) {
    return { key, change: 'layout', layout }
  }
  // Tabs place trees and bindings; only other record kinds publish order.
  const tabs = diffKind(before.tabs, after.tabs, true)
  const paneTrees = diffKind(before.paneTrees, after.paneTrees, false)
  const bindings = diffKind(before.bindings, after.bindings, false)
  const editorFiles = diffKind(before.editorFiles, after.editorFiles, true)
  const editorDrafts = diffKind(before.editorDrafts, after.editorDrafts, false)
  const browserTabs = diffKind(before.browserTabs, after.browserTabs, true)
  const changes: WorkspaceLayoutRecordChanges = {
    ...(before.workspaceJson !== after.workspaceJson ? { workspace: after.workspace } : {}),
    ...(tabs ? { tabs } : {}),
    ...(paneTrees ? { paneTrees } : {}),
    ...(bindings ? { bindings } : {}),
    ...(editorFiles ? { editorFiles } : {}),
    ...(editorDrafts ? { editorDrafts } : {}),
    ...(browserTabs ? { browserTabs } : {})
  }
  return Object.keys(changes).length > 0 ? { key, change: 'records', ...changes } : null
}

function applyKind<T>(
  records: T[],
  changes: LayoutRecordChanges<T> | undefined,
  keyOf: (record: T) => string,
  ordered: boolean
): T[] {
  if (!changes) {
    return records
  }
  const byKey = new Map(records.map((record) => [keyOf(record), record]))
  for (const key of changes.removed ?? []) {
    byKey.delete(key)
  }
  for (const record of changes.set ?? []) {
    byKey.set(keyOf(record), record)
  }
  if (!ordered) {
    return [...byKey.values()]
  }
  const order = changes.order ?? records.map(keyOf)
  const placed = new Set(order)
  if ([...byKey.keys()].some((key) => !placed.has(key))) {
    throw new Error('layout records: a record is missing from its order')
  }
  return order.map((key) => {
    const record = byKey.get(key)
    if (record === undefined) {
      throw new Error(`layout records: order names a missing record ${key}`)
    }
    return record
  })
}

/** Apply to the reader’s last layout, or remove it. Throw on missing bases or broken orders so the reader fetches a fresh host snapshot. */
export function applyWorkspaceLayoutRecordChange(
  before: PublishedWorkspaceLayout | undefined,
  change: WorkspaceLayoutRecordChange
): PublishedWorkspaceLayout | undefined {
  if (change.change === 'removed') {
    return undefined
  }
  if (change.change === 'layout') {
    return change.layout
  }
  if (!before) {
    throw new Error(`layout records: a change for unknown workspace ${change.key}`)
  }
  return joinPublishedLayout(
    applyPublishedLayoutRecordChanges(splitPublishedLayout(before), change)
  )
}

export function applyPublishedLayoutRecordChanges(
  records: PublishedLayoutRecords,
  change: WorkspaceLayoutRecordChanges
): PublishedLayoutRecords {
  return {
    workspace: change.workspace ?? records.workspace,
    tabs: applyKind(records.tabs, change.tabs, RECORD_KEYS.tabs, true),
    paneTrees: applyKind(records.paneTrees, change.paneTrees, RECORD_KEYS.paneTrees, false),
    bindings: applyKind(records.bindings, change.bindings, RECORD_KEYS.bindings, false),
    editorFiles: applyKind(records.editorFiles, change.editorFiles, RECORD_KEYS.editorFiles, true),
    editorDrafts: applyKind(
      records.editorDrafts,
      change.editorDrafts,
      RECORD_KEYS.editorDrafts,
      false
    ),
    browserTabs: applyKind(records.browserTabs, change.browserTabs, RECORD_KEYS.browserTabs, true)
  }
}
