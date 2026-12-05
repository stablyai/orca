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
import type { GroupClaimReturnTo, GroupWindowClaim } from './window-claims'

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

/** S10: the first editor tab showing a file, which is open in one window per workspace. */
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
 * S10: the tab of another window that already shows the file an open names, when the sender draws none
 * on it; the open then focuses that tab instead of making a second one.
 */
export function fileTabElsewhere(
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

/** S10: a tab and every other tab of the workspace on the same editor file, in group then strip order. */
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

/** S8: when a tab window holding one popped-out group closes or moves back, its tabs go back into their
 * origin strip (before the tab that followed them, else at the end) if the receiver draws that strip.
 * Null means the groups simply show again where they are. */
export function moveBackCommand(
  model: Pick<WorkspaceLayoutModel, 'workspaces'>,
  claims: readonly GroupWindowClaim[],
  receiverDraws: (groupId: string) => boolean
): CommandOf<'moveTabs'> | null {
  const claim = claims.length === 1 ? claims[0] : undefined
  const workspace = claim && model.workspaces[claim.workspaceKey]
  const returnTo = claim?.returnTo
  if (!claim || !workspace || !returnTo || returnTo.groupId === claim.groupId) {
    return null
  }
  const origin = workspace.groups.find((group) => group.id === returnTo.groupId)
  const group = workspace.groups.find((entry) => entry.id === claim.groupId)
  if (!origin || !group?.tabOrder.length || !receiverDraws(origin.id)) {
    return null
  }
  const before = returnTo.beforeTabId === null ? -1 : origin.tabOrder.indexOf(returnTo.beforeTabId)
  const base = before === -1 ? origin.tabOrder.length : before
  return {
    type: 'moveTabs',
    workspace: claim.workspaceKey,
    toGroupId: origin.id,
    moves: group.tabOrder.map((tabId, index) => ({ tabId, index: base + index }))
  }
}
