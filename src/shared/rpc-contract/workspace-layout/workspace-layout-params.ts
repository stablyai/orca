import * as z from 'zod'
import { browserTabClientHostSchema } from '../../browser/client-hosting/browser-tab-client-host'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  RestartPaneCommand,
  SleepCommand,
  StartPaneCommand,
  WakeCommand
} from './workspace-layout-sleep-wake-params'
import { RenameTabsCommand } from './workspace-layout-rename-tabs-params'
import { EditorFileRecord, EditorViewRecord } from './workspace-layout-editor-file-params'
import {
  SetDrawnGroupRatiosCommand,
  SetGroupRatiosCommand,
  SetPaneRatiosCommand
} from './workspace-layout-ratio-params'
import {
  ApplyDefaultTabsCommand,
  CreateTerminalTabCommand,
  NewGroupSplit
} from './workspace-layout-terminal-tab-params'
import { buildWorkspaceLayoutPaneCommands } from './workspace-layout-pane-commands'
import { openTabFolderField } from './workspace-layout-open-tab-folder-params'

export const LayoutSubscribeParams = lazyZodSchema(() =>
  z
    .object({
      /** Workspace keys to receive; every workspace when absent or 'all'. */
      workspaces: z.union([z.literal('all'), z.array(z.string().min(1))]).optional(),
      /** Paired server environment to fan out from desktop main's single upstream stream. */
      environmentId: z.string().min(1).optional(),
      /** Refresh a live paired upstream before emitting the initial snapshot (stall recovery). */
      refresh: z.literal(true).optional()
    })
    .nullish()
)

export const LayoutUnsubscribeParams = lazyZodSchema(() =>
  z.object({
    subscriptionId: z.string().min(1, 'Missing subscriptionId')
  })
)

function reportedWorkspaceView() {
  const id = z.string().min(1)
  return z.object({
    activeGroupId: id.nullable(),
    activeTabByGroup: z.record(id, id.nullable()).optional(),
    recentTabsByGroup: z.record(id, z.array(id)).optional(),
    focusedLeafByTab: z.record(id, id.nullable()).optional(),
    expandedLeafByTab: z.record(id, id.nullable()).optional(),
    editorFiles: z
      .record(
        id,
        z.object({
          isDirty: z.literal(true).optional(),
          isUntitled: z.literal(true).optional(),
          draftVersion: z.string().optional()
        })
      )
      .optional()
  })
}

/** A paired desktop's view of the server's workspaces: each one's shown group, null for none. */
export const LayoutReportViewParams = lazyZodSchema(() =>
  z.object({
    activeGroupByWorkspace: z.record(z.string().min(1), z.string().min(1).nullable()),
    /** Each named workspace's whole view; older servers strip it and keep the group only. */
    viewByWorkspace: z.record(z.string().min(1), reportedWorkspaceView()).optional(),
    /** A re-send after a reconnect, not a change the user made: it never outranks a live report. */
    refresh: z.literal(true).optional(),
    /** Window identity within a shared control connection; omitted by older callers. */
    viewId: z.string().min(1).optional(),
    /** Explicit cleanup when a paired desktop window closes while its control connection stays open. */
    closed: z.literal(true).optional(),
    /** Full set of currently live window viewIds on this connection; prunes crashed windows without closing the socket. */
    liveViewIds: z.array(z.string().min(1)).optional()
  })
)

function buildWorkspaceLayoutApplySchema() {
  const workspace = z.string().min(1)
  const tabId = z.string().min(1)
  const onTab = { workspace, tabId }
  const onBrowserPage = {
    workspace,
    browserTabId: z.string().min(1),
    pageId: z.string().min(1)
  }

  /** Preserve window-created browser tab/page IDs for immediate callers; refuse collisions and replay opens idempotently. */
  const OpenBrowserTabCommand = z.object({
    type: z.literal('openBrowserTab'),
    workspace,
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
    split: NewGroupSplit,
    tabFolder: openTabFolderField(),
    // A paired desktop's own tab; its server stamps the pairing. Older servers drop it.
    clientHost: browserTabClientHostSchema.optional()
  })

  /** Preserve window chat IDs for status/attention; refuse collisions and replay opens idempotently. */
  const OpenAgentSessionTabCommand = z.object({
    type: z.literal('openAgentSessionTab'),
    ...onTab,
    sessionId: z.string().min(1),
    agent: z.string().min(1),
    groupId: z.string().min(1).optional(),
    afterTabId: z.string().min(1).optional(),
    index: z.number().int().nonnegative().optional(),
    createdAt: z.number().int().nonnegative().optional(),
    split: NewGroupSplit,
    tabFolder: openTabFolderField()
  })

  /** A bot group's room tab; its entity is the group id. */
  const OpenRoomTabCommand = z.object({
    type: z.literal('openRoomTab'),
    ...onTab,
    botGroupId: z.string().min(1),
    groupId: z.string().min(1).optional(),
    afterTabId: z.string().min(1).optional(),
    index: z.number().int().nonnegative().optional(),
    createdAt: z.number().int().nonnegative().optional(),
    split: NewGroupSplit,
    tabFolder: openTabFolderField()
  })

  /** A page the window added to a browser tab, under its own id. */
  const OpenBrowserPageCommand = z.object({ type: z.literal('openBrowserPage'), ...onBrowserPage })
  const CloseBrowserPageCommand = z.object({
    type: z.literal('closeBrowserPage'),
    ...onBrowserPage
  })

  /** A converted page replaces the rendered resource without moving its tab-bar slot. */
  const ReplaceTabContentCommand = z.object({
    type: z.literal('replaceTabContent'),
    workspace,
    replacement: z.object({
      kind: z.literal('browser-page'),
      browserTabId: z.string().min(1),
      pageId: z.string().min(1),
      newPageId: z.string().min(1)
    })
  })

  const SetBrowserTabProfileCommand = z.object({
    type: z.literal('setBrowserTabProfile'),
    workspace,
    browserTabId: z.string().min(1),
    profileId: z.string().min(1).nullable(),
    sessionPartition: z.string().min(1).nullable()
  })

  const PromotePreviewTabCommand = z.object({ type: z.literal('promotePreviewTab'), ...onTab })

  const ClearEditorFileUntitledCommand = z.object({
    type: z.literal('clearEditorFileUntitled'),
    workspace,
    fileId: z.string().min(1)
  })

  /** The window applied the workspace's default tabs (or it had none); main records it, once. */
  const SetDefaultTabsAppliedCommand = z.object({
    type: z.literal('setDefaultTabsApplied'),
    workspace
  })

  /** A simulator tab under the id the window drew it with, which is also its entity. */
  const OpenSimulatorTabCommand = z.object({
    type: z.literal('openSimulatorTab'),
    ...onTab,
    groupId: z.string().min(1).optional(),
    afterTabId: z.string().min(1).optional(),
    index: z.number().int().nonnegative().optional(),
    createdAt: z.number().int().nonnegative().optional(),
    split: NewGroupSplit,
    tabFolder: openTabFolderField()
  })

  /** Move restored editor tabs to the window-resolved owning workspace, preserving proposed IDs. */
  const MoveTabToWorkspaceCommand = z.object({
    type: z.literal('moveTabToWorkspace'),
    workspace,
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
    workspace,
    renames: EditorFileRenames,
    /** Other workspaces' renames of the same disk move: all are applied, or none. */
    alsoIn: z
      .array(z.object({ workspace, renames: EditorFileRenames }))
      .min(1)
      .optional()
  })

  const SetTabFolderCommand = z.object({
    type: z.literal('setTabFolder'),
    workspace,
    tabIds: z.array(z.string().min(1)).min(1),
    folder: z
      .union([
        z.object({ id: z.string().min(1), name: z.string().optional() }),
        z.object({ name: z.string() })
      ])
      .nullable()
  })

  const UpdateTabFolderCommand = z.object({
    type: z.literal('updateTabFolder'),
    workspace,
    groupId: z.string().min(1),
    folderId: z.string().min(1),
    name: z.string().optional(),
    color: z.union([z.string().min(1), z.null()]).optional(),
    collapsed: z.boolean().optional()
  })

  const pane = buildWorkspaceLayoutPaneCommands()

  return z.object({
    command: z.discriminatedUnion('type', [
      CreateTerminalTabCommand,
      pane.SplitPaneCommand,
      pane.ClosePaneCommand,
      pane.RenamePaneCommand,
      pane.EqualizePanesCommand,
      pane.MovePaneCommand,
      pane.MovePaneToTabCommand,
      SetPaneRatiosCommand,
      pane.SetChatPaneCommand,
      pane.MoveTabCommand,
      pane.MoveTabsCommand,
      pane.SplitGroupCommand,
      pane.CreateEmptyGroupCommand,
      pane.CloseEmptyGroupCommand,
      SetGroupRatiosCommand,
      SetDrawnGroupRatiosCommand,
      pane.CloseTabsCommand,
      pane.RenameTabCommand,
      RenameTabsCommand,
      pane.SetTabPropsCommand,
      SetTabFolderCommand,
      UpdateTabFolderCommand,
      pane.MovePaneToNewTabCommand,
      OpenBrowserTabCommand,
      OpenBrowserPageCommand,
      CloseBrowserPageCommand,
      ReplaceTabContentCommand,
      SetBrowserTabProfileCommand,
      pane.OpenEditorTabCommand,
      OpenAgentSessionTabCommand,
      PromotePreviewTabCommand,
      ClearEditorFileUntitledCommand,
      OpenSimulatorTabCommand,
      OpenRoomTabCommand,
      MoveTabToWorkspaceCommand,
      RenameEditorFilesCommand,
      SleepCommand,
      WakeCommand,
      StartPaneCommand,
      RestartPaneCommand,
      SetDefaultTabsAppliedCommand,
      ApplyDefaultTabsCommand
    ]),
    /** Force save-first durability on the server (used by paired-server ownership-port commits). */
    durable: z.boolean().optional()
  })
}

/** Layout-owner command: main mints IDs except window-proposed terminal/browser/editor/chat/simulator tabs,
 * browser pages and groups created by NewGroupSplit. */
export const LayoutApplyParams = lazyZodSchema(buildWorkspaceLayoutApplySchema)
