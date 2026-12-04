import * as z from 'zod'
import { isTerminalLeafId } from '../../workspace-layout/stable-pane-id'
import { SleepCommand, StartPaneCommand, WakeCommand } from './workspace-layout-sleep-wake-params'
import { RenameTabsCommand } from './workspace-layout-rename-tabs-params'
import { EditorFileRecord, EditorViewRecord } from './workspace-layout-editor-file-params'
import { SetGroupRatiosCommand, SetPaneRatiosCommand } from './workspace-layout-ratio-params'
import {
  MoveTabClusterCommand,
  SetTabClusterCommand,
  UpdateTabClusterCommand
} from './workspace-layout-cluster-params'
import {
  ApplyDefaultTabsCommand,
  CreateTerminalTabCommand,
  NewGroupSplit
} from './workspace-layout-terminal-tab-params'

export const LayoutSubscribeParams = z
  .object({
    /** Workspace keys to receive; every workspace when absent or 'all'. */
    workspaces: z.union([z.literal('all'), z.array(z.string().min(1))]).optional()
  })
  .nullish()

export const LayoutUnsubscribeParams = z.object({
  subscriptionId: z.string().min(1, 'Missing subscriptionId')
})

/** A paired desktop's view of the server's workspaces: each one's shown group, null for none. */
export const LayoutReportViewParams = z.object({
  activeGroupByWorkspace: z.record(z.string().min(1), z.string().min(1).nullable()),
  /** A re-send after a reconnect, not a change the user made: it never outranks a live report. */
  refresh: z.literal(true).optional()
})

const OnPane = {
  workspace: z.string().min(1),
  tabId: z.string().min(1),
  leafId: z.string().min(1)
}

/** `newLeafId`: a pane the window already split under its own id (a tab's startup splits). */
const SplitPaneCommand = z.object({
  type: z.literal('splitPane'),
  ...OnPane,
  direction: z.enum(['horizontal', 'vertical']),
  newLeafId: z.string().refine(isTerminalLeafId).optional()
})

/** Main marks a close as the user's; the window cannot send that mark. */
const ClosePaneCommand = z.object({ type: z.literal('closePane'), ...OnPane })

/** A title is trimmed and non-empty; null clears it. */
const RenamePaneCommand = z.object({
  type: z.literal('renamePane'),
  ...OnPane,
  title: z.union([z.string().trim().min(1), z.null()])
})

const MovePaneCommand = z.object({
  type: z.literal('movePane'),
  ...OnPane,
  targetLeafId: z.string().min(1),
  side: z.enum(['left', 'right', 'top', 'bottom'])
})

/** The pane a tab's chat view shows; null clears it. */
const SetChatPaneCommand = z.object({
  type: z.literal('setChatPane'),
  workspace: OnPane.workspace,
  tabId: OnPane.tabId,
  leafId: z.union([z.string().min(1), z.null()])
})

const EqualizePanesCommand = z.object({
  type: z.literal('equalizePanes'),
  workspace: OnPane.workspace,
  tabId: OnPane.tabId
})

const OnTab = { workspace: OnPane.workspace, tabId: OnPane.tabId }

/** Within one group too: a reorder is a move to the tab's own group. */
const MoveTabCommand = z.object({
  type: z.literal('moveTab'),
  ...OnTab,
  toGroupId: z.string().min(1),
  index: z.number().int().nonnegative(),
  // Optional so an older main still takes the move; it places by `index`.
  afterTabId: z.union([z.string().min(1), z.null()]).optional(),
  isPinned: z.boolean().optional()
})

/** Main mints the new group's id, or moves a lone tab's group whole. */
const SplitGroupCommand = z.object({
  type: z.literal('splitGroup'),
  ...OnTab,
  besideGroupId: z.string().min(1),
  direction: z.enum(['left', 'right', 'up', 'down'])
})

/** Record terminal closes with the window’s reason; editor closes leave no terminal record. */
const CloseTabsCommand = z.object({
  type: z.literal('closeTabs'),
  workspace: OnPane.workspace,
  tabIds: z.tuple([z.string().min(1)]),
  recordClose: z.enum(['user', 'cleanup']).optional()
})

/** Use window-proposed editor IDs, rejecting collisions; placement/preview replacement follows window rules. */
const OpenEditorTabCommand = z.object({
  type: z.literal('openEditorTab'),
  ...OnTab,
  fileId: z.string().min(1),
  contentType: z.enum(['editor', 'diff', 'conflict-review', 'check-details', 'git-graph']),
  file: EditorFileRecord.optional(),
  view: EditorViewRecord.optional(),
  groupId: z.string().min(1).optional(),
  /** Where in the group a reopened tab goes back to. */
  index: z.number().int().nonnegative().optional(),
  preview: z.literal(true).optional(),
  createdAt: z.number().int().nonnegative().optional(),
  split: NewGroupSplit
})

/** A window's drag-out of one pane into a new tab; main mints the tab's id. */
const MovePaneToNewTabCommand = z.object({
  type: z.literal('movePaneToNewTab'),
  ...OnPane,
  groupId: z.string().min(1),
  index: z.number().int().nonnegative().optional(),
  /** The terminal the window's pane shows now, when it has one. */
  windowDetach: z.object({
    ptyId: z.string().min(1).max(512).nullable(),
    /** The pane's folder, where an unbound pane's new shell starts. */
    startupCwd: z.string().min(1).optional()
  })
})

const AiVaultTitle = z.object({
  agent: z.enum(['claude', 'codex']),
  sessionId: z.string(),
  title: z.string(),
  kind: z.enum(['named', 'fallback']).optional().catch(undefined)
})

/** A tab's rename: a title as the window stores it today; null clears it. */
const RenameTabCommand = z.discriminatedUnion('kind', [
  z.object({
    type: z.literal('renameTab'),
    ...OnTab,
    kind: z.enum(['custom', 'generated']),
    title: z.union([z.string(), z.null()]),
    expected: z
      .object({ entityId: z.string(), executionHostId: z.string(), customTitle: z.string() })
      .optional()
  }),
  z.object({
    type: z.literal('renameTab'),
    ...OnTab,
    kind: z.literal('aiVault'),
    title: z.union([AiVaultTitle, z.null()])
  })
])

const SetTabPropsCommand = z.object({
  type: z.literal('setTabProps'),
  ...OnTab,
  color: z.union([z.string(), z.null()]).optional(),
  isPinned: z.boolean().optional(),
  viewMode: z.enum(['terminal', 'chat']).optional(),
  clearLaunchAgent: z.literal(true).optional()
})

/** Preserve window-created browser tab/page IDs for immediate callers; refuse collisions and replay opens idempotently. */
const OpenBrowserTabCommand = z.object({
  type: z.literal('openBrowserTab'),
  workspace: OnPane.workspace,
  tabId: z.string().min(1),
  browserTabId: z.string().min(1),
  pageId: z.string().min(1),
  profileId: z.string().min(1).nullable().optional(),
  sessionPartition: z.string().min(1).nullable().optional(),
  groupId: z.string().min(1).optional(),
  afterTabId: z.string().min(1).optional(),
  index: z.number().int().nonnegative().optional(),
  createdAt: z.number().int().nonnegative().optional(),
  browserCreatedAt: z.number().int().nonnegative().optional(),
  split: NewGroupSplit
})

/** Preserve window chat IDs for status/attention; refuse collisions and replay opens idempotently. */
const OpenAgentSessionTabCommand = z.object({
  type: z.literal('openAgentSessionTab'),
  ...OnTab,
  sessionId: z.string().min(1),
  agent: z.string().min(1),
  groupId: z.string().min(1).optional(),
  afterTabId: z.string().min(1).optional(),
  index: z.number().int().nonnegative().optional(),
  createdAt: z.number().int().nonnegative().optional(),
  split: NewGroupSplit
})

/** A bot group's room tab; its entity is the group id. */
const OpenRoomTabCommand = z.object({
  type: z.literal('openRoomTab'),
  ...OnTab,
  botGroupId: z.string().min(1),
  groupId: z.string().min(1).optional(),
  afterTabId: z.string().min(1).optional(),
  index: z.number().int().nonnegative().optional(),
  createdAt: z.number().int().nonnegative().optional(),
  split: NewGroupSplit
})

const OnBrowserPage = {
  workspace: OnPane.workspace,
  browserTabId: z.string().min(1),
  pageId: z.string().min(1)
}

/** A page the window added to a browser tab, under its own id. */
const OpenBrowserPageCommand = z.object({ type: z.literal('openBrowserPage'), ...OnBrowserPage })

const CloseBrowserPageCommand = z.object({ type: z.literal('closeBrowserPage'), ...OnBrowserPage })

/** A converted page replaces the rendered resource without moving its tab-bar slot. */
const ReplaceTabContentCommand = z.object({
  type: z.literal('replaceTabContent'),
  workspace: OnPane.workspace,
  replacement: z.object({
    kind: z.literal('browser-page'),
    browserTabId: z.string().min(1),
    pageId: z.string().min(1),
    newPageId: z.string().min(1)
  })
})

const SetBrowserTabProfileCommand = z.object({
  type: z.literal('setBrowserTabProfile'),
  workspace: OnPane.workspace,
  browserTabId: z.string().min(1),
  profileId: z.string().min(1).nullable(),
  sessionPartition: z.string().min(1).nullable()
})

const PromotePreviewTabCommand = z.object({ type: z.literal('promotePreviewTab'), ...OnTab })

/** The window applied the workspace's default tabs (or it had none); main records it, once. */
const SetDefaultTabsAppliedCommand = z.object({
  type: z.literal('setDefaultTabsApplied'),
  workspace: OnPane.workspace
})

/** A simulator tab under the id the window drew it with, which is also its entity. */
const OpenSimulatorTabCommand = z.object({
  type: z.literal('openSimulatorTab'),
  ...OnTab,
  groupId: z.string().min(1).optional(),
  afterTabId: z.string().min(1).optional(),
  index: z.number().int().nonnegative().optional(),
  createdAt: z.number().int().nonnegative().optional(),
  split: NewGroupSplit
})

/** Move restored editor tabs to the window-resolved owning workspace, preserving proposed IDs (F42). */
const MoveTabToWorkspaceCommand = z.object({
  type: z.literal('moveTabToWorkspace'),
  workspace: OnPane.workspace,
  toWorkspace: z.string().min(1),
  tabs: z
    .array(
      z.object({
        tabId: z.string().min(1),
        newTabId: z.string().min(1),
        newEntityId: z.string().min(1),
        view: EditorViewRecord.optional()
      })
    )
    .min(1),
  groupId: z.string().min(1),
  file: EditorFileRecord.optional()
})

/** Apply disk renames to window-proposed editor IDs: move edit records and update non-plain tab view paths. */
const EditorFileRenames = z
  .array(
    z.object({
      fileId: z.string().min(1),
      newFileId: z.string().min(1),
      record: z.object({ fromFilePath: z.string().min(1), file: EditorFileRecord }).optional(),
      view: EditorViewRecord.optional()
    })
  )
  .min(1)

const RenameEditorFilesCommand = z.object({
  type: z.literal('renameEditorFiles'),
  workspace: OnPane.workspace,
  renames: EditorFileRenames,
  /** Other workspaces' renames of the same disk move: all are applied, or none. */
  alsoIn: z
    .array(z.object({ workspace: OnPane.workspace, renames: EditorFileRenames }))
    .min(1)
    .optional()
})

/** Layout-owner command: main mints IDs except window-proposed terminal/browser/editor/chat/simulator tabs,
 * browser pages and groups created by NewGroupSplit. */
export const LayoutApplyParams = z.object({
  command: z.discriminatedUnion('type', [
    CreateTerminalTabCommand,
    SplitPaneCommand,
    ClosePaneCommand,
    RenamePaneCommand,
    EqualizePanesCommand,
    MovePaneCommand,
    SetPaneRatiosCommand,
    SetChatPaneCommand,
    MoveTabCommand,
    SplitGroupCommand,
    SetGroupRatiosCommand,
    CloseTabsCommand,
    RenameTabCommand,
    RenameTabsCommand,
    SetTabPropsCommand,
    SetTabClusterCommand,
    UpdateTabClusterCommand,
    MoveTabClusterCommand,
    MovePaneToNewTabCommand,
    OpenBrowserTabCommand,
    OpenBrowserPageCommand,
    CloseBrowserPageCommand,
    ReplaceTabContentCommand,
    SetBrowserTabProfileCommand,
    OpenEditorTabCommand,
    OpenAgentSessionTabCommand,
    PromotePreviewTabCommand,
    OpenSimulatorTabCommand,
    OpenRoomTabCommand,
    MoveTabToWorkspaceCommand,
    RenameEditorFilesCommand,
    SleepCommand,
    WakeCommand,
    StartPaneCommand,
    SetDefaultTabsAppliedCommand,
    ApplyDefaultTabsCommand
  ])
})
