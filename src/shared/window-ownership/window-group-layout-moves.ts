// The shared-layout steps of popping tabs out to a tab window and back; each is a normal layout command.

import { TAB_CONTENT_TRAITS } from '../workspace-layout/tab-groups/tab-types'
import {
  editorTabFile,
  editorTabShowsFile
} from '../workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { groupShowsTabFile } from '../workspace-layout/editor-tabs/workspace-layout-workspace-move'
import { applyLayoutCommand } from '../workspace-layout/workspace-layout-commands'
import type {
  CommandOf,
  LayoutContext,
  LayoutRefusalCode
} from '../workspace-layout/workspace-layout-command-types'
import type {
  WorkspaceLayout,
  WorkspaceLayoutModel
} from '../workspace-layout/workspace-layout-model'
import type { GroupClaimReturnTo } from './window-claims'

export type PoppedOutGroup =
  | {
      readonly ok: true
      readonly model: WorkspaceLayoutModel
      /** The group the tab window claims. */
      readonly groupId: string
      /** Set when the tabs left a strip that keeps other tabs. */
      readonly returnTo?: GroupClaimReturnTo
    }
  | { readonly ok: false; readonly code: LayoutRefusalCode }

function groupOfTab(workspace: WorkspaceLayout, tabId: string) {
  return workspace.groups.find((group) => group.tabOrder.includes(tabId))
}

/** The first editor tab showing a file, which is open in one window per workspace. */
export function editorTabOfFile(
  workspace: WorkspaceLayout,
  file: { filePath: string; runtimeEnvironmentId?: string | null }
): string | undefined {
  const owner = {
    filePath: file.filePath,
    runtimeEnvironmentId: file.runtimeEnvironmentId ?? undefined
  }
  return workspace.tabs.find(
    (tab) =>
      TAB_CONTENT_TRAITS[tab.kind].visibleType === 'editor' &&
      editorTabShowsFile(tab.entityId, owner, workspace.worktreeId)
  )?.id
}

type OpenedFile = { filePath: string; runtimeEnvironmentId?: string | null }

/**
 * The tab of another window that already shows the file an open names, when the sender draws none
 * on it; the open then focuses that tab instead of making a second one.
 */
function fileTabElsewhere(
  workspace: WorkspaceLayout,
  open: {
    fileId?: string
    file?: OpenedFile
    /** A diff names its file here; its `fileId` is the diff's own id. */
    view?: { file?: OpenedFile }
  },
  shows: (tab: WorkspaceLayout['tabs'][number]) => boolean
): string | undefined {
  const named = open.file ?? open.view?.file
  const filePath = named?.filePath ?? open.fileId
  if (!filePath) {
    return undefined
  }
  const file = { filePath, runtimeEnvironmentId: named?.runtimeEnvironmentId ?? undefined }
  const onFile = workspace.tabs.filter(
    (tab) =>
      TAB_CONTENT_TRAITS[tab.kind].visibleType === 'editor' &&
      (tab.entityId === open.fileId || editorTabShowsFile(tab.entityId, file, workspace.worktreeId))
  )
  return onFile.some(shows) ? undefined : onFile[0]?.id
}

/** The tab of another window that already shows the group room an open names, as `fileTabElsewhere`. */
function roomTabElsewhere(
  workspace: WorkspaceLayout,
  roomId: string,
  shows: (tab: WorkspaceLayout['tabs'][number]) => boolean
): string | undefined {
  const onRoom = workspace.tabs.filter((tab) => tab.kind === 'room' && tab.entityId === roomId)
  return onRoom.some(shows) ? undefined : onRoom[0]?.id
}

/** The tab another window shows for what this command opens, when the sender draws none on it. */
export function openedTabElsewhere(
  workspace: WorkspaceLayout,
  command:
    | ({ type: 'openEditorTab' } & Parameters<typeof fileTabElsewhere>[1])
    | { type: 'openRoomTab'; botGroupId: string },
  shows: (tab: WorkspaceLayout['tabs'][number]) => boolean
): string | undefined {
  return command.type === 'openRoomTab'
    ? roomTabElsewhere(workspace, command.botGroupId, shows)
    : fileTabElsewhere(workspace, command, shows)
}

/** A tab and every other tab of the workspace on the same editor file, in group then strip order. */
export function tabsPoppedOutWith(workspace: WorkspaceLayout, tabId: string): string[] {
  const tab = workspace.tabs.find((entry) => entry.id === tabId)
  const file =
    tab && TAB_CONTENT_TRAITS[tab.kind].visibleType === 'editor'
      ? editorTabFile(workspace, tab.entityId)
      : undefined
  if (!tab || !file) {
    return tab ? [tabId] : []
  }
  const siblings = new Set(
    workspace.tabs
      .filter(
        (entry) =>
          TAB_CONTENT_TRAITS[entry.kind].visibleType === 'editor' &&
          editorTabFile(workspace, entry.entityId) === file
      )
      .map((entry) => entry.id)
  )
  return [
    tabId,
    ...workspace.groups
      .flatMap((group) => group.tabOrder)
      .filter((id) => id !== tabId && siblings.has(id))
  ]
}

/** Put `tabIds` (first one leading) into one group for a tab window: their own group when they are all of
 * it, else a new group split to the right of the first tab's group, which records where to return.
 * A sibling showing the same file as a tab already in that group, in the same kind, closes into it. */
export function popOutTabs(
  model: WorkspaceLayoutModel,
  workspaceKey: string,
  tabIds: readonly string[],
  context: LayoutContext
): PoppedOutGroup {
  const workspace = model.workspaces[workspaceKey]
  const first = tabIds[0]
  const source = workspace && first !== undefined ? groupOfTab(workspace, first) : undefined
  if (!workspace || !source) {
    return { ok: false, code: 'tab_not_found' }
  }
  const moving = new Set(tabIds)
  let next = model
  let groupId = source.id
  let returnTo: GroupClaimReturnTo | undefined
  if (!source.tabOrder.every((id) => moving.has(id))) {
    const split = applyLayoutCommand(
      model,
      {
        type: 'splitGroup',
        workspace: workspaceKey,
        tabId: first!,
        besideGroupId: source.id,
        direction: 'right'
      },
      context
    )
    if (!split.ok || !split.result.groupId) {
      return { ok: false, code: split.ok ? 'invalid_params' : split.code }
    }
    next = split.model
    groupId = split.result.groupId
    const after = source.tabOrder.slice(source.tabOrder.indexOf(first!) + 1)
    returnTo = { groupId: source.id, beforeTabId: after.find((id) => !moving.has(id)) ?? null }
  }
  // A sibling of the same kind as a tab already there folds into it: a group shows a file once per kind.
  const folds: string[] = []
  for (const tabId of tabIds) {
    const current = next.workspaces[workspaceKey]!
    const target = current.groups.find((group) => group.id === groupId)!
    const tab = current.tabs.find((entry) => entry.id === tabId)
    if (!tab || target.tabOrder.includes(tabId)) {
      continue
    }
    if (groupShowsTabFile(current, groupId, tab)) {
      folds.push(tabId)
      continue
    }
    const moved = applyLayoutCommand(
      next,
      {
        type: 'moveTab',
        workspace: workspaceKey,
        tabId,
        toGroupId: groupId,
        index: target.tabOrder.length
      },
      context
    )
    if (!moved.ok) {
      return moved
    }
    next = moved.model
  }
  if (folds.length > 0) {
    const closed = applyLayoutCommand(
      next,
      // The file record and its draft stay with the tab kept.
      { type: 'closeTabs', workspace: workspaceKey, tabIds: folds },
      context
    )
    if (!closed.ok) {
      return closed
    }
    next = closed.model
  }
  return { ok: true, model: next, groupId, ...(returnTo ? { returnTo } : {}) }
}

/** Where tabs moved to a window land, however they were moved: the strip they came from if the window draws
 * it (before the tab that followed them, else at the end), else its active strip, else its first. Null when
 * it draws none. */
export function landingCommand(
  workspace: WorkspaceLayout,
  tabIds: readonly string[],
  receiver: {
    readonly draws: (groupId: string) => boolean
    readonly activeGroupId?: string | null
  },
  returnTo?: GroupClaimReturnTo
): CommandOf<'moveTabs'> | null {
  const drawn = workspace.groups.filter((group) => receiver.draws(group.id))
  const strip =
    drawn.find((group) => group.id === returnTo?.groupId) ??
    drawn.find((group) => group.id === receiver.activeGroupId) ??
    drawn[0]
  if (!strip) {
    return null
  }
  return {
    type: 'moveTabs',
    workspace: workspace.worktreeId,
    toGroupId: strip.id,
    moves: landingMoves(workspace.tabs, strip.tabOrder, returnTo?.beforeTabId ?? null, tabIds)
  }
}

/** Unpinned tabs land after the pinned tabs they would precede, since a strip keeps its pinned tabs first. */
function landingMoves(
  tabs: WorkspaceLayout['tabs'],
  tabOrder: readonly string[],
  beforeTabId: string | null,
  tabIds: readonly string[]
): CommandOf<'moveTabs'>['moves'] {
  const order = [...tabOrder]
  const before = beforeTabId === null ? -1 : order.indexOf(beforeTabId)
  let index = before === -1 ? order.length : before
  const pinned = new Set(tabs.filter((tab) => tab.isPinned).map((tab) => tab.id))
  return tabIds.map((tabId) => {
    if (!pinned.has(tabId)) {
      // The pinned run can start after an unpinned bot Home tab.
      while (pinned.has(order[index]!)) {
        index++
      }
    }
    order.splice(index, 0, tabId)
    const move = { tabId, index }
    index++
    return move
  })
}
