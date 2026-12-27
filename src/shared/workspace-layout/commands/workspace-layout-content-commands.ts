import { applied, refuse, workspaceOrEmpty, type Applied } from './workspace-layout-command-steps'
import type { CommandOf, LayoutContext } from '../workspace-layout-command-types'
import { editorOpenFileId } from '../editor-tabs/workspace-layout-editor-open-file-id'
import { sameEditorFile } from '../editor-tabs/workspace-layout-editor-tab-file'
import { admitsInitialSurface } from './workspace-layout-initial-surface'
import type { LayoutEditorView } from '../editor-tabs/layout-editor-view'
import type {
  LayoutContentTab,
  LayoutEditorFile,
  LayoutTab,
  WorkspaceLayoutModel
} from '../workspace-layout-model'
import { withWorkspace } from './workspace-layout-removal'
import { withRefreshedClientHost } from './workspace-layout-browser-client-host'
import { placeContentTab, promotePreviewTab } from './workspace-layout-tab-commands'

function contentTab(
  context: LayoutContext,
  fields: Pick<LayoutContentTab, 'kind' | 'entityId'> & Partial<LayoutContentTab>
): LayoutContentTab {
  return {
    id: context.mintId(),
    createdAt: context.now(),
    customTitle: null,
    color: null,
    ...fields
  }
}

/** Reuse the same file in the target group, updating its record and pinning nonpreview opens. Other split groups may keep their own tab for that file. */
export function openEditorTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'openEditorTab'>,
  context: LayoutContext
): Applied {
  const key = command.workspace
  const workspace = model.workspaces[key]
  const fileId =
    command.fileId ??
    (command.file
      ? editorOpenFileId(workspace ?? { worktreeId: key, tabs: [] }, command.file)
      : undefined)
  if (!fileId) {
    return refuse('invalid_params')
  }
  const sameFile = (tab: LayoutTab): boolean =>
    tab.entityId === fileId && tab.kind === command.contentType
  const drawn = drawnTabOpen(model, key, command.tabId, sameFile)
  if (drawn) {
    // The same tab sent again: an open that rewrote its record or view (a conflict open) updates both.
    if (!drawn.ok || !command.tabId) {
      return drawn
    }
    const next = withEditorFile(drawn.model, key, command.file)
    return applied(withEditorView(next, key, command.tabId, command.view), drawn.result)
  }
  const hasExistingGroups = workspace?.groups.some((entry) => entry.tabOrder.length > 0)
  if (
    command.groupId &&
    hasExistingGroups &&
    !workspace?.groups.some((entry) => entry.id === command.groupId)
  ) {
    // Another group would put the tab where its sender did not. With only empty split groups left,
    // the sender drew the workspace before main's frame did: the tab lands in main's first one.
    return refuse('group_not_found')
  }
  const target = withSendersGroup(model, key, command.groupId)
  const group =
    target.workspaces[key]?.groups.find((entry) => entry.id === command.groupId) ??
    target.workspaces[key]?.groups[0]
  const existing = workspace?.tabs.find(
    (tab) => sameFile(tab) && group?.tabOrder.includes(tab.id) === true
  )
  if (existing) {
    const pinned =
      existing.isPreview && !command.preview
        ? promotePreviewTab(model, {
            type: 'promotePreviewTab',
            workspace: key,
            tabId: existing.id
          })
        : applied(model)
    const next = withEditorFile(pinned.ok ? pinned.model : model, key, command.file)
    return applied(withEditorView(next, key, existing.id, command.view), { tabId: existing.id })
  }
  const tab = contentTab(context, {
    ...(command.tabId ? { id: command.tabId } : {}),
    ...(command.createdAt !== undefined ? { createdAt: command.createdAt } : {}),
    kind: command.contentType,
    entityId: fileId,
    ...(command.preview ? { isPreview: true } : {})
  })
  const placed = placeContentTab(target, key, tab, command, context)
  const next = withEditorFile(placed.model, key, command.file)
  return applied(withEditorView(next, key, tab.id, command.view), {
    tabId: tab.id,
    refused: placed.refused
  })
}

function withEditorFile(
  model: WorkspaceLayoutModel,
  key: string,
  file: LayoutEditorFile | undefined
): WorkspaceLayoutModel {
  if (!file) {
    return model
  }
  const workspace = model.workspaces[key]!
  const readOnlyFile = file.hostAuthorizedPath
    ? workspace.editorFiles?.find((entry) => entry.readOnly === true && sameEditorFile(entry, file))
    : undefined
  if (readOnlyFile) {
    return withWorkspace(model, key, {
      ...workspace,
      editorFiles: workspace.editorFiles?.map((entry) =>
        entry === readOnlyFile ? { ...entry, hostAuthorizedPath: true } : entry
      )
    })
  }
  const files = (workspace.editorFiles ?? []).filter((entry) => !sameEditorFile(entry, file))
  return withWorkspace(model, key, { ...workspace, editorFiles: [...files, file] })
}

function withEditorView(
  model: WorkspaceLayoutModel,
  key: string,
  tabId: string,
  view: LayoutEditorView | undefined
): WorkspaceLayoutModel {
  if (!view) {
    return model
  }
  const workspace = model.workspaces[key]!
  return withWorkspace(model, key, {
    ...workspace,
    ...(view.view.mode === 'pull-request' && view.file.sourceControlOwnerHostId
      ? {
          tabs: workspace.tabs.map((tab) =>
            tab.id === tabId
              ? { ...tab, sourceControlOwnerHostId: view.file.sourceControlOwnerHostId }
              : tab
          )
        }
      : {}),
    editorViews: { ...workspace.editorViews, [tabId]: view }
  })
}

export function openBrowserTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'openBrowserTab'>,
  context: LayoutContext
): Applied {
  const key = command.workspace
  // A host's tab is named by its page; a window names its tab-bar entry and record itself.
  const browserTabId = command.browserTabId ?? command.pageId ?? context.mintId()
  const tabId = command.tabId ?? browserTabId
  const pageId = command.pageId ?? context.mintId()
  // Only a window's open names its record; a host's is checked against its saved pages first.
  const taken = command.browserTabId
    ? takenBrowserTabIds(model, key, { tabId, browserTabId, pageId })
    : null
  if (taken) {
    return taken.ok && command.clientHost
      ? withRefreshedClientHost(taken, key, browserTabId, command.clientHost)
      : taken
  }
  const tab = contentTab(context, {
    kind: 'browser',
    id: tabId,
    entityId: browserTabId,
    ...(command.createdAt !== undefined ? { createdAt: command.createdAt } : {})
  })
  const next = placeContentTab(model, key, tab, command, context).model
  const workspace = next.workspaces[key]!
  const browserTab = {
    id: browserTabId,
    sessionProfileId: command.profileId ?? null,
    ...(command.sessionPartition ? { sessionPartition: command.sessionPartition } : {}),
    pageIds: [pageId],
    createdAt: command.browserCreatedAt ?? tab.createdAt,
    ...(command.clientHost ? { clientHost: command.clientHost } : {})
  }
  return applied(
    withWorkspace(next, key, {
      ...workspace,
      browserTabs: [...(workspace.browserTabs ?? []), browserTab]
    }),
    { tabId: tab.id, pageId }
  )
}

/** Resent drawn opens are idempotent; reject IDs held by another tab/page, and return null when free. */
function takenBrowserTabIds(
  model: WorkspaceLayoutModel,
  key: string,
  ids: { tabId: string; browserTabId: string; pageId: string }
): Applied | null {
  const own = model.workspaces[key]
  const record = own?.browserTabs?.find((entry) => entry.id === ids.browserTabId)
  if (
    record?.pageIds?.includes(ids.pageId) &&
    own?.tabs.some((tab) => tab.id === ids.tabId && tab.entityId === ids.browserTabId)
  ) {
    return applied(model, { tabId: ids.tabId, pageId: ids.pageId })
  }
  const workspaces = Object.values(model.workspaces)
  if (
    workspaces.some((workspace) =>
      workspace.tabs.some((tab) =>
        [tab.id, tab.entityId].some((id) => id === ids.tabId || id === ids.browserTabId)
      )
    )
  ) {
    return refuse('tab_exists')
  }
  return holdsBrowserPage(model, ids.pageId) ? refuse('page_exists') : null
}

export function holdsBrowserPage(model: WorkspaceLayoutModel, pageId: string): boolean {
  return Object.values(model.workspaces).some((workspace) =>
    workspace.browserTabs?.some((entry) => entry.pageIds?.includes(pageId))
  )
}

/** One tab per room, the group's original room or a thread, in the group's home workspace: an open
 *  under another tab id focuses the room's shown tab instead of adding a second. */
export function openRoomTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'openRoomTab'>,
  context: LayoutContext
): Applied {
  const sameRoom = (tab: LayoutTab) => tab.kind === 'room' && tab.entityId === command.botGroupId
  const drawn = drawnTabOpen(model, command.workspace, command.tabId, sameRoom)
  if (drawn) {
    return drawn
  }
  const shown = model.workspaces[command.workspace]?.tabs.find(
    (tab) => sameRoom(tab) && context.visibility?.tab(tab) !== false
  )
  if (shown) {
    return applied(model, { tabId: shown.id })
  }
  const tab = contentTab(context, {
    ...(command.tabId ? { id: command.tabId } : {}),
    ...(command.createdAt !== undefined ? { createdAt: command.createdAt } : {}),
    kind: 'room',
    entityId: command.botGroupId
  })
  const target = withSendersGroup(model, command.workspace, command.groupId)
  return applied(placeContentTab(target, command.workspace, tab, command, context).model, {
    tabId: tab.id
  })
}

export function openAgentSessionTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'openAgentSessionTab'>,
  context: LayoutContext
): Applied {
  if (
    command.initial &&
    !admitsInitialSurface(model, command.workspace, command.initial, context.visibility)
  ) {
    return applied(model)
  }
  const drawn = drawnTabOpen(
    model,
    command.workspace,
    command.tabId,
    (tab) => tab.kind === 'agent-session' && tab.entityId === command.sessionId
  )
  if (drawn) {
    return drawn
  }
  // One chat, one tab: an open under another slot id shows the tab the chat already has.
  const shown = model.workspaces[command.workspace]?.tabs.find(
    (tab) => tab.kind === 'agent-session' && tab.entityId === command.sessionId
  )
  if (shown) {
    return applied(model, { tabId: shown.id })
  }
  const tab = contentTab(context, {
    ...(command.tabId ? { id: command.tabId } : {}),
    ...(command.createdAt !== undefined ? { createdAt: command.createdAt } : {}),
    kind: 'agent-session',
    entityId: command.sessionId,
    agentSessionAgent: command.agent
  })
  const target = withSendersGroup(model, command.workspace, command.groupId)
  return applied(placeContentTab(target, command.workspace, tab, command, context).model, {
    tabId: tab.id
  })
}

/** Drawn tab IDs make resent or already-saved opens idempotent; rejects IDs held by another tab. Null proceeds with creation. */
export function drawnTabOpen(
  model: WorkspaceLayoutModel,
  key: string,
  tabId: string | undefined,
  sameContent: (tab: LayoutTab) => boolean
): Applied | null {
  if (!tabId) {
    return null
  }
  const drawn = model.workspaces[key]?.tabs.find((tab) => tab.id === tabId)
  if (drawn && sameContent(drawn)) {
    return applied(model, { tabId: drawn.id })
  }
  const holds = Object.values(model.workspaces).some((entry) =>
    entry.tabs.some((tab) => tab.id === tabId)
  )
  return holds ? refuse('tab_exists') : null
}

/** A workspace with no group takes the sender's, as the window keeps its emptied root group. */
export function withSendersGroup(
  model: WorkspaceLayoutModel,
  key: string,
  groupId: string | undefined
): WorkspaceLayoutModel {
  const workspace = model.workspaces[key]
  if (!groupId || workspace?.groups.length) {
    return model
  }
  return withWorkspace(model, key, {
    ...workspaceOrEmpty(model, key),
    groups: [{ id: groupId, tabOrder: [] }]
  })
}
