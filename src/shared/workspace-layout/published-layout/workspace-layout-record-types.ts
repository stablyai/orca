// Keyed record types for incremental workspace layout frames.

import type { EditorDraft } from '../persistence/workspace-layout-beside'
import type { LayoutClosedTab } from '../workspace-layout-model'
import type {
  PublishedBrowserTab,
  PublishedEditorFile,
  PublishedPane,
  PublishedTab,
  PublishedTerminal,
  PublishedWorkspaceLayout
} from './workspace-layout-published'

export type PublishedWorkspaceFields = Omit<
  PublishedWorkspaceLayout,
  'tabs' | 'editorFiles' | 'editorDrafts' | 'browserTabs'
>

/** Per-file unsaved editor draft record keyed by `editorFileKey` so draft edits never resend the workspace record or other files' drafts. */
export type PublishedEditorDraftRecord = EditorDraft & {
  key: string
}

/** Tab row excluding pane tree/bindings; retains terminal creation fields. */
export type PublishedTabRow = Omit<PublishedTab, 'terminal'> & {
  terminal?: Omit<PublishedTerminal, 'root' | 'panes' | 'chatLeafId'>
}

export type PublishedTreePane = Omit<
  PublishedPane,
  | 'ptyId'
  | 'terminalHandle'
  | 'ptyGeneration'
  | 'status'
  | 'statusReason'
  | 'exitCode'
  | 'resumeOutcome'
  | 'launchStatus'
>

export type PublishedPaneTree = Pick<PublishedTerminal, 'root' | 'chatLeafId'> & {
  tabId: string
  /** In tree order. */
  panes: PublishedTreePane[]
}

/** Separate binding/status/resume outcome from the tree so terminal starts and respawns do not rewrite it. */
export type PublishedPaneBinding = Pick<
  PublishedPane,
  | 'leafId'
  | 'ptyId'
  | 'terminalHandle'
  | 'ptyGeneration'
  | 'status'
  | 'statusReason'
  | 'exitCode'
  | 'resumeOutcome'
  | 'launchStatus'
>

export type PublishedRecordKinds = {
  tabs: PublishedTabRow
  paneTrees: PublishedPaneTree
  bindings: PublishedPaneBinding
  editorFiles: PublishedEditorFile
  editorDrafts: PublishedEditorDraftRecord
  browserTabs: PublishedBrowserTab
}

export type PublishedRecordKind = keyof PublishedRecordKinds

export type PublishedLayoutRecords = { workspace: PublishedWorkspaceFields } & {
  [Kind in PublishedRecordKind]: PublishedRecordKinds[Kind][]
}

/** One kind's changes: `set` adds or replaces by key; `order` is every key in order, sent when it changed. */
export type LayoutRecordChanges<T> = { set?: T[]; removed?: string[]; order?: string[] }

export type WorkspaceLayoutRecordChanges = {
  workspace?: PublishedWorkspaceFields
  closedTerminalTabs?: LayoutRecordChanges<LayoutClosedTab & { tabId: string }>
} & {
  [Kind in PublishedRecordKind]?: LayoutRecordChanges<PublishedRecordKinds[Kind]>
}

export type WorkspaceLayoutRemovedReason = 'window-transfer'

export type WorkspaceLayoutRecordChange =
  | { key: string; change: 'removed'; reason?: WorkspaceLayoutRemovedReason }
  /** A workspace new to the stream, or one whose records repeat a key, goes whole. */
  | { key: string; change: 'layout'; layout: PublishedWorkspaceLayout }
  | ({ key: string; change: 'records' } & WorkspaceLayoutRecordChanges)
