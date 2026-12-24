// Loader separates layout from view selections, reported content facts and untouched carried fields; Serializer recombines them into compatible disk records.

import { pickStoredFields } from './stored-record-fields'
import type { SleepingAgentSessionRecord } from '../../agent-session/lifecycle/agent-session-resume'
import type { BrowserWorkspace } from '../../browser/workspaces/browser-workspace-types'
import type { ClosedTerminalTabTombstonesByTabId } from '../terminal-surfaces/closed-terminal-tab-tombstones'
import type { TabGroup } from '../tab-groups/tab-types'
import type { TerminalLayoutSnapshot, TerminalTab } from '../terminal-tab-types'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../workspace-session/workspace-session-state-types'

type SessionFieldOwner = 'layout' | 'view' | 'fact' | 'carried' | 'legacy'

/** Every stored session field and who owns it; a new field fails typecheck until it is placed. */
export const SESSION_FIELD_OWNERS = {
  activeRepoId: 'view',
  activeWorkspaceKey: 'view',
  activeWorkspaceExecutionHostId: 'view',
  activeWorktreeId: 'view',
  activeTabId: 'view',
  tabsByWorktree: 'layout',
  terminalLayoutsByTabId: 'layout',
  localOnlyScrollbackByTabId: 'fact',
  activeWorktreeIdsOnShutdown: 'carried',
  openFilesByWorktree: 'layout',
  activeFileIdByWorktree: 'view',
  markdownFrontmatterVisible: 'view',
  browserTabsByWorktree: 'layout',
  browserPagesByWorkspace: 'fact',
  activeBrowserTabIdByWorktree: 'view',
  clientHostedBrowserPagesByWorktree: 'layout',
  clientHostedBrowserCloseIntentsByEnvironment: 'carried',
  pairedTerminalTabCloseIntentsByEnvironment: 'carried',
  activeTabTypeByWorktree: 'view',
  browserUrlHistory: 'carried',
  workspaceDocHistory: 'carried',
  activeTabIdByWorktree: 'view',
  unifiedTabs: 'layout',
  tabGroups: 'layout',
  tabGroupLayouts: 'layout',
  activeGroupIdByWorktree: 'view',
  activeConnectionIdsAtShutdown: 'carried',
  remoteSessionIdsByTabId: 'carried',
  lastVisitedAtByWorktreeId: 'view',
  // Stamped by the host on its teammates' partition; no window writes it.
  tabListChangedAtByWorktree: 'carried',
  defaultTerminalTabsAppliedByWorktreeId: 'layout',
  sleepingAgentSessionsByPaneKey: 'layout',
  terminalPtyIncarnationsByPaneKey: 'layout',
  terminalTopologyRevisionByRepoId: 'layout',
  // Applied and cleared by the Loader; never written again.
  terminalSurfaceTombstonesByPaneKey: 'legacy',
  closedTerminalTabTombstonesByTabId: 'layout',
  closedTerminalPanesByPaneKey: 'layout'
} as const satisfies Record<keyof WorkspaceSessionState, SessionFieldOwner>

type FieldsOwnedBy<Owner extends SessionFieldOwner> = {
  [Key in keyof typeof SESSION_FIELD_OWNERS]: (typeof SESSION_FIELD_OWNERS)[Key] extends Owner
    ? Key
    : never
}[keyof typeof SESSION_FIELD_OWNERS]

export type ViewSessionField = FieldsOwnedBy<'view'>
export type FactSessionField = FieldsOwnedBy<'fact'>
export type CarriedSessionField = FieldsOwnedBy<'carried'>

export const VIEW_SESSION_FIELDS = /* @__PURE__ */ sessionFieldsOwnedBy('view')
export const FACT_SESSION_FIELDS = /* @__PURE__ */ sessionFieldsOwnedBy('fact')
export const CARRIED_SESSION_FIELDS = /* @__PURE__ */ sessionFieldsOwnedBy('carried')

function sessionFieldsOwnedBy<Owner extends SessionFieldOwner>(
  owner: Owner
): FieldsOwnedBy<Owner>[] {
  const owners: Record<string, SessionFieldOwner> = SESSION_FIELD_OWNERS
  return Object.keys(owners).filter((key): key is FieldsOwnedBy<Owner> => owners[key] === owner)
}

/** The desktop window's own view record, stored in today's selection fields for downgrades. */
export type DesktopLayoutView = Pick<WorkspaceSessionState, ViewSessionField> & {
  /** Workspace key → group id. */
  groups: Record<string, Record<string, Pick<TabGroup, 'activeTabId' | 'recentTabIds'>>>
  /** Workspace key → tab id. */
  lastFocusedAt: Record<string, Record<string, number>>
  /** Terminal tab id → focused and expanded pane. */
  panes: Record<string, Pick<TerminalLayoutSnapshot, 'activeLeafId' | 'expandedLeafId'>>
  /** Workspace key → file key (`editorFileKey`) → unsaved draft. */
  editorDrafts: Record<string, Record<string, EditorDraft>>
}

export const PRIMARY_EDITOR_DRAFT_FIELDS = [
  'dirtyDraftContent',
  'lastKnownDiskSignature',
  'loadedFileIdentity',
  'guardAliasWrites'
] as const

export const EDITOR_DRAFT_FIELDS = [...PRIMARY_EDITOR_DRAFT_FIELDS, 'strandedDrafts'] as const
export type EditorDraft = Pick<PersistedOpenFile, (typeof EDITOR_DRAFT_FIELDS)[number]>

export function editorDraftSnapshot(file: EditorDraft, content: string): EditorDraft {
  return { ...pickStoredFields(file, PRIMARY_EDITOR_DRAFT_FIELDS), dirtyDraftContent: content }
}

export function sameEditorDraft(a: EditorDraft | null, b: EditorDraft | null): boolean {
  return (
    a === b ||
    (a !== null && b !== null && PRIMARY_EDITOR_DRAFT_FIELDS.every((key) => a[key] === b[key]))
  )
}

export const BROWSER_TAB_LAYOUT_FIELDS = [
  'id',
  'label',
  'sessionProfileId',
  'sessionPartition',
  'pageIds',
  'createdAt',
  'clientHost'
] as const satisfies readonly (keyof BrowserWorkspace)[]

/** Fields the workspace holds once for all its records. */
export const BROWSER_TAB_WORKSPACE_FIELDS = ['worktreeId'] as const

export type BrowserTabLiveState = Omit<
  BrowserWorkspace,
  (typeof BROWSER_TAB_LAYOUT_FIELDS)[number] | (typeof BROWSER_TAB_WORKSPACE_FIELDS)[number]
>

/** A browser tab whose host view has not reported a page yet. */
export const BLANK_BROWSER_TAB_STATE: BrowserTabLiveState = {
  url: '',
  title: '',
  loading: false,
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  loadError: null
}

/** Serializer derives last PTY from pane bindings; generation remains the window-owned remount key. */
export type TerminalRowFacts = Pick<TerminalTab, 'title' | 'generation'>

export type PaneScrollback = { buffer?: string; scrollbackRef?: string }

/** Facts views or the PTY host report; the runtime keeps them beside the layout. */
export type LayoutContentFacts = Pick<WorkspaceSessionState, FactSessionField> & {
  /** Workspace key → tab id → tab-bar label of a non-terminal tab (a terminal's is its title). */
  tabLabels: Record<string, Record<string, string>>
  /** Terminal tab id → live title (written as row title and tab-bar label) and remount generation. */
  terminalRows: Record<string, TerminalRowFacts>
  /** Leaf id → the pane's saved scrollback. */
  scrollback: Record<string, PaneScrollback>
  /** Workspace key → browser tab id → live page state. */
  browserTabs: Record<string, Record<string, BrowserTabLiveState>>
}

export type CarriedSessionFields = Pick<WorkspaceSessionState, CarriedSessionField> & {
  /** Pane layouts with no terminal tab; kept as stored so the rules check still reports them. */
  unownedTerminalLayouts: Record<string, TerminalLayoutSnapshot>
  /** Records naming no loaded pane (or, for closed tabs, workspace), kept as stored. */
  unplacedSleepingRecords: Record<string, SleepingAgentSessionRecord>
  unplacedIncarnations: Record<string, string>
  unplacedClosedTabs: ClosedTerminalTabTombstonesByTabId
}

/** Whether main owns the field's records on the main-owned layout path (a layout or legacy field). */
export function isLayoutSessionField(field: string): boolean {
  const owners: Readonly<Record<string, SessionFieldOwner>> = SESSION_FIELD_OWNERS
  const owner = Object.hasOwn(owners, field) ? owners[field] : undefined
  return owner === 'layout' || owner === 'legacy'
}

/** The save minus its layout fields: on the main-owned path a window's copy of them is never read. */
export function withoutLayoutSessionFields<T extends object>(save: T): T {
  const kept = Object.entries(save).filter(([field]) => !isLayoutSessionField(field))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the save minus some of its own fields.
  return Object.fromEntries(kept) as T
}
