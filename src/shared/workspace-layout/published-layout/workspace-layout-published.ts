import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
// Explicit layout.subscribe wire projection includes terminal startup inputs and permits live pane titles/status. Persistence-only records and view selection stay private.

import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import {
  executionHostOfPartition,
  type WorkspaceSessionPartitionId
} from '../../workspace-session/teammate-homes-session-partition'
import type { AiVaultSessionTitle } from '../../ai-vault/contracts/ai-vault-session-title'
import type { BrowserPageAnnotation } from '../../browser/element-grab/browser-grab-types'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { TabContentType, TabGroupLayoutNode } from '../tab-groups/tab-types'
import type { TerminalPaneLayoutNode } from '../terminal-tab-types'
import { pickStoredFields } from '../persistence/stored-record-fields'
import {
  EDITOR_DRAFT_FIELDS,
  type BrowserTabLiveState,
  type EditorDraft
} from '../persistence/workspace-layout-beside'
import type { PersistedBrowserPage } from '../../workspace-session/workspace-session-state-types'
import { collectLayoutLeafIdsInOrder } from '../terminal-topology/terminal-pane-tree'
import {
  tabsInOrder,
  type LayoutBrowserTab,
  type LayoutClosedTab,
  type LayoutEditorFile,
  type LayoutTab,
  type LayoutTerminalCreation,
  type WorkspaceLayout
} from '../workspace-layout-model'
import { editorFileKey } from '../editor-tabs/workspace-layout-editor-tab-file'
import { tabExecutionHostId } from '../editor-tabs/workspace-layout-tab-host'
import type { LayoutEditorView } from '../editor-tabs/layout-editor-view'

export type PublishedPane = {
  leafId: string
  /** Absent while unbound. */
  ptyId?: string
  /** Attachable remote handle when `ptyId` is live on the host; omitted for local subscribers. */
  terminalHandle?: string
  /** Rises on each pty bind, retire and rollback of the pane in this process (a same-id respawn too). */
  ptyGeneration?: number
  /** `ptyId` when the pane brought it from another workspace. */
  movedPtyId?: string
  title?: string
  /** Unsaved live terminal title; each view chooses its tab title from its focused pane. */
  liveTitle?: string
  /** Main's start of the pane's terminal, while it has none: live state, never saved. */
  status?: PaneStartStatus
  /** Why a start failed or is held, for the pane's card. */
  statusReason?: string
  /** The refused start was the pane's first and no saved record holds it: asking for it again starts nothing. */
  startFinal?: true
  /** Exit code of a main-retained exited pane, for the Terminal exited overlay. */
  exitCode?: number
  /** Unsaved outcome for the terminal main started; absent on older hosts/plain starts and removed when that terminal changes. */
  resumeOutcome?: PaneResumeOutcome
  /** Unsaved: the "working" status the agent main launched in a window tab starts with, while that terminal stays bound. */
  launchStatus?: PaneLaunchStatus
}

/** The agent and prompt a launch shows as working until the agent reports its own status. */
export type PaneLaunchStatus = { agent: TuiAgent; prompt: string }

/** restored: resumed the agent; resume-unavailable: unverifiable agent session forced a fresh start. */
export type PaneResumeOutcome = 'restored' | 'resume-unavailable'

/** A status means no view may attach ptyId yet: it names restore input or a kept exit.
 * starting/resuming: main is starting; failed: start failed; sleeping: resume on first view/use; held: a newer terminal service may still run it; exited: main retained its ended process for inspection/restart. */
export type PaneStartStatus = 'starting' | 'failed' | 'sleeping' | 'resuming' | 'held' | 'exited'

export type PublishedTerminal = {
  root: TerminalPaneLayoutNode | null
  /** In tree order. */
  panes: PublishedPane[]
  chatLeafId?: string
  /** Fallback "Terminal N" title. */
  defaultTitle?: string
} & Pick<
  LayoutTerminalCreation,
  'shellOverride' | 'forceHostRuntime' | 'startupCwd' | 'launchAgent'
>

export type PublishedTab = {
  id: string
  kind: TabContentType
  entityId: string
  /** The host that runs the tab's content: an editor tab's file owner, else the partition's host. */
  executionHostId: ExecutionHostId
  createdAt: number
  customTitle: string | null
  generatedTitle?: string | null
  aiVaultTitle?: AiVaultSessionTitle | null
  quickCommandLabel?: string | null
  color: string | null
  isPinned?: boolean
  viewMode?: 'terminal' | 'chat'
  isPreview?: boolean
  sourceControlOwnerHostId?: ExecutionHostId
  agentSessionAgent?: AgentType
  terminal?: PublishedTerminal
  /** What a non-plain editor tab shows, so a window lacking its open file can rebuild it. */
  editorView?: LayoutEditorView
}

export type PublishedEditorFile = Pick<
  LayoutEditorFile,
  | 'filePath'
  | 'relativePath'
  | 'language'
  | 'readOnly'
  | 'liveTail'
  | 'isUntitled'
  | 'deleteUntouchedOnClose'
  | 'runtimeEnvironmentId'
  | 'externalSshTargetId'
>

/** `createdAt` is optional on the wire: a host from before it was published omits it. */
export type PublishedBrowserTab = Omit<LayoutBrowserTab, 'createdAt'> & { createdAt?: number }

/** Addressed by its workspace key alone; which partition owns it stays the host's routing. */
export type PublishedWorkspaceLayout = {
  worktreeId: string
  /** Desktop windows use main's close records to distinguish a closed tab from a missing one. */
  closedTerminalTabs?: Record<string, LayoutClosedTab>
  /** In canonical tab order. */
  groups: { id: string; tabIds: string[] }[]
  groupLayout?: TabGroupLayoutNode
  /** In canonical tab order. */
  tabs: PublishedTab[]
  editorFiles: PublishedEditorFile[]
  /** Unsaved drafts (`editorFileKey` → `EditorDraft`) for writable open files; omitted when clean. */
  editorDrafts?: Record<string, EditorDraft>
  browserTabs: PublishedBrowserTab[]
  /** Set for a window that draws only some groups: the paths of the files whose tabs are in the others. */
  filesInOtherWindows?: string[]
  /** Desktop-window-only browser tab live state (url, title, activePageId) attached on full layout delivery. */
  browserTabStates?: Record<string, BrowserTabLiveState>
  /** Desktop-window-only persisted browser pages keyed by browserWorkspaceId, attached on full layout delivery. */
  browserPagesByWorkspace?: Record<string, PersistedBrowserPage[]>
  /** Desktop-window-only unsent browser annotations keyed by browserPageId for paired-server tabs. */
  browserAnnotationsByPageId?: Record<string, BrowserPageAnnotation[]>
}

export function publishEditorView(editorView: LayoutEditorView): LayoutEditorView {
  const { file } = editorView
  return {
    view: editorView.view,
    file: {
      filePath: file.filePath,
      relativePath: file.relativePath,
      language: file.language,
      ...pickStoredFields(file, [
        'worktreeId',
        'runtimeEnvironmentId',
        'externalSshTargetId',
        'sourceControlOwnerHostId',
        'readOnly'
      ])
    }
  }
}

export function publishEditorFile(file: LayoutEditorFile): PublishedEditorFile {
  return {
    filePath: file.filePath,
    relativePath: file.relativePath,
    language: file.language,
    ...pickStoredFields(file, [
      'readOnly',
      'liveTail',
      'isUntitled',
      'deleteUntouchedOnClose',
      'runtimeEnvironmentId',
      'externalSshTargetId'
    ])
  }
}

function publishTab(
  tab: LayoutTab,
  workspace: WorkspaceLayout,
  hostId: ExecutionHostId
): PublishedTab {
  const published: PublishedTab = {
    id: tab.id,
    kind: tab.kind,
    entityId: tab.entityId,
    executionHostId: tabExecutionHostId(tab, workspace, hostId),
    createdAt: tab.createdAt,
    customTitle: tab.customTitle,
    color: tab.color,
    ...pickStoredFields(tab, [
      'generatedTitle',
      'aiVaultTitle',
      'quickCommandLabel',
      'isPinned',
      'viewMode',
      'isPreview',
      'sourceControlOwnerHostId',
      'agentSessionAgent'
    ])
  }
  const editorView = workspace.editorViews?.[tab.id]
  if (editorView) {
    published.editorView = publishEditorView(editorView)
  }
  if (tab.kind === 'terminal') {
    const panes = collectLayoutLeafIdsInOrder(tab.panes.root).map((leafId): PublishedPane => {
      const leaf = workspace.leaves?.[leafId]
      return {
        leafId,
        ...(leaf ? pickStoredFields(leaf, ['ptyId', 'ptyGeneration', 'movedPtyId', 'title']) : {})
      }
    })
    published.terminal = {
      root: tab.panes.root,
      panes,
      ...pickStoredFields(tab.panes, ['chatLeafId']),
      ...pickStoredFields(tab.terminal, [
        'defaultTitle',
        'shellOverride',
        'forceHostRuntime',
        'startupCwd',
        'launchAgent'
      ])
    }
  }
  return published
}

export function publishEditorDrafts(
  editorFiles: readonly LayoutEditorFile[] | undefined,
  editorDrafts: Readonly<Record<string, EditorDraft>> | undefined
): Record<string, EditorDraft> | undefined {
  if (!editorFiles?.length || !editorDrafts) {
    return undefined
  }
  let published: Record<string, EditorDraft> | undefined
  for (const file of editorFiles) {
    if (file.readOnly === true) {
      continue
    }
    const key = editorFileKey(file)
    const draft = editorDrafts[key]
    if (!draft || draft.dirtyDraftContent === undefined) {
      continue
    }
    published ??= {}
    published[key] = pickStoredFields(draft, EDITOR_DRAFT_FIELDS)
  }
  return published
}

export function publishWorkspaceLayout(
  workspace: WorkspaceLayout,
  partition: WorkspaceSessionPartitionId,
  editorDrafts?: Readonly<Record<string, EditorDraft>>
): PublishedWorkspaceLayout {
  const publishedDrafts = publishEditorDrafts(workspace.editorFiles, editorDrafts)
  const hostId = executionHostOfPartition(partition)
  return {
    worktreeId: workspace.worktreeId,
    groups: workspace.groups.map((group) => ({ id: group.id, tabIds: [...group.tabOrder] })),
    ...(workspace.groupLayout ? { groupLayout: workspace.groupLayout } : {}),
    tabs: tabsInOrder(workspace).map((tab) => publishTab(tab, workspace, hostId)),
    editorFiles: (workspace.editorFiles ?? []).map(publishEditorFile),
    ...(publishedDrafts ? { editorDrafts: publishedDrafts } : {}),
    browserTabs: (workspace.browserTabs ?? []).map((tab) => ({
      id: tab.id,
      ...pickStoredFields(tab, [
        'createdAt',
        'label',
        'sessionProfileId',
        'sessionPartition',
        'pageIds',
        'clientHost'
      ])
    }))
  }
}
