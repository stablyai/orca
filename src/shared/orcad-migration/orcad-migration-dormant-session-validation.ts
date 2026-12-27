import type { WorkspaceSessionState } from '../workspace-session/workspace-session-state-types'
import { parseWorkspaceSession } from '../workspace-session/workspace-session-schema'
import {
  ownedEditorFileId,
  paneBelongsToTerminalLayout
} from '../workspace-session/workspace-session-pane-ownership'

export function parseOrcadMigrationDormantWorkspaceSession(value: unknown): WorkspaceSessionState {
  const parsed = parseWorkspaceSession(value)
  if (!parsed.ok) {
    throw new Error(`orcad_migration_dormant_workspace_session_invalid:${parsed.error}`)
  }
  return parsed.value
}

type OwnsKey = (ownerKey: string) => boolean

/** The first violation, in this order, names the error. */
export function assertOrcadMigrationDormantWorkspaceSessionReferences(args: {
  session: WorkspaceSessionState
  owns: OwnsKey
  repositoryIds: ReadonlySet<string>
}): void {
  const { session, owns, repositoryIds } = args
  const terminalTabIds = assertTerminalTabs(session, owns)
  assertOpenFiles(session, owns)
  assertMarkdownScope(session, owns)
  const browserWorkspaceOwnerById = assertBrowserWorkspaces(session, owns)
  assertBrowserPages(session, owns, browserWorkspaceOwnerById)
  const clientPageOwnerById = assertClientHostedPages(session, owns, browserWorkspaceOwnerById)
  assertClientHostedCloseIntents(session, owns, clientPageOwnerById)
  for (const terminalTabId of assertUnifiedTabs(session, owns)) {
    terminalTabIds.add(terminalTabId)
  }
  assertTabGroups(session, owns)
  assertOwnerRecordKeys(owns, [
    session.activeFileIdByWorktree,
    session.activeBrowserTabIdByWorktree,
    session.activeTabTypeByWorktree,
    session.activeTabIdByWorktree,
    session.tabGroupLayouts,
    session.activeGroupIdByWorktree,
    session.lastVisitedAtByWorktreeId,
    session.defaultTerminalTabsAppliedByWorktreeId
  ])
  assertTerminalLayouts(session, terminalTabIds)
  assertFocus(session, owns, repositoryIds, terminalTabIds)
  for (const entry of Object.values(session.terminalSurfaceTombstonesByPaneKey ?? {})) {
    assertOwner(owns, entry.worktreeId)
  }
  assertSleepingAgents(session, owns, terminalTabIds)
  for (const repoId of Object.keys(session.terminalTopologyRevisionByRepoId ?? {})) {
    if (!repositoryIds.has(repoId)) {
      throw new Error('orcad_migration_dormant_workspace_session_topology_scope_invalid')
    }
  }
  assertNoLiveOrClientState(session)
}

function assertTerminalTabs(session: WorkspaceSessionState, owns: OwnsKey): Set<string> {
  const terminalTabIds = new Set<string>()
  for (const [ownerKey, tabs] of Object.entries(session.tabsByWorktree)) {
    assertOwner(owns, ownerKey)
    for (const tab of tabs) {
      assertOwner(owns, tab.worktreeId)
      if (tab.ptyId) {
        throw new Error('orcad_migration_dormant_workspace_session_pty_invalid')
      }
      addUniqueSessionId(terminalTabIds, tab.id)
    }
  }
  return terminalTabIds
}

function assertOpenFiles(session: WorkspaceSessionState, owns: OwnsKey): void {
  for (const [ownerKey, files] of Object.entries(session.openFilesByWorktree ?? {})) {
    assertOwner(owns, ownerKey)
    for (const file of files) {
      assertOwner(owns, file.worktreeId)
      if (file.externalSshTargetId) {
        throw new Error('orcad_migration_dormant_workspace_session_external_file_invalid')
      }
      if (file.runtimeEnvironmentId) {
        throw new Error('orcad_migration_dormant_workspace_session_file_runtime_invalid')
      }
    }
  }
}

function assertMarkdownScope(session: WorkspaceSessionState, owns: OwnsKey): void {
  const markdownFileIdCounts = new Map<string, number>()
  for (const [ownerKey, files] of Object.entries(session.openFilesByWorktree ?? {})) {
    if (!owns(ownerKey)) {
      continue
    }
    for (const file of files) {
      for (const fileId of [
        file.filePath,
        ownedEditorFileId(file.filePath, ownerKey, file.runtimeEnvironmentId)
      ]) {
        markdownFileIdCounts.set(fileId, (markdownFileIdCounts.get(fileId) ?? 0) + 1)
      }
    }
  }
  for (const fileId of Object.keys(session.markdownFrontmatterVisible ?? {})) {
    if (markdownFileIdCounts.get(fileId) !== 1) {
      throw new Error('orcad_migration_dormant_workspace_session_markdown_scope_invalid')
    }
  }
}

function assertBrowserWorkspaces(
  session: WorkspaceSessionState,
  owns: OwnsKey
): Map<string, string> {
  const ownerById = new Map<string, string>()
  for (const [ownerKey, workspaces] of Object.entries(session.browserTabsByWorktree ?? {})) {
    assertOwner(owns, ownerKey)
    for (const workspace of workspaces) {
      assertOwner(owns, workspace.worktreeId)
      if (workspace.sessionProfileId || workspace.sessionPartition) {
        throw new Error('orcad_migration_dormant_workspace_session_browser_profile_invalid')
      }
      addUniqueSessionOwner(ownerById, workspace.id, ownerKey)
    }
  }
  return ownerById
}

function assertBrowserPages(
  session: WorkspaceSessionState,
  owns: OwnsKey,
  browserWorkspaceOwnerById: ReadonlyMap<string, string>
): void {
  for (const [workspaceId, pages] of Object.entries(session.browserPagesByWorkspace ?? {})) {
    if (!browserWorkspaceOwnerById.has(workspaceId)) {
      throw new Error('orcad_migration_dormant_workspace_session_browser_page_scope_invalid')
    }
    pages.forEach((page) => assertOwner(owns, page.worktreeId))
  }
}

function assertClientHostedPages(
  session: WorkspaceSessionState,
  owns: OwnsKey,
  browserWorkspaceOwnerById: ReadonlyMap<string, string>
): Map<string, string> {
  const ownerById = new Map<string, string>()
  for (const [ownerKey, pages] of Object.entries(
    session.clientHostedBrowserPagesByWorktree ?? {}
  )) {
    assertOwner(owns, ownerKey)
    pages.forEach((page) => {
      if (browserWorkspaceOwnerById.get(page.workspaceId) !== ownerKey) {
        throw new Error('orcad_migration_dormant_workspace_session_client_page_scope_invalid')
      }
      addUniqueSessionOwner(ownerById, page.browserPageId, ownerKey)
    })
  }
  return ownerById
}

function assertClientHostedCloseIntents(
  session: WorkspaceSessionState,
  owns: OwnsKey,
  clientPageOwnerById: ReadonlyMap<string, string>
): void {
  const closeIntentKeys = new Set<string>()
  for (const [environmentId, intents] of Object.entries(
    session.clientHostedBrowserCloseIntentsByEnvironment ?? {}
  )) {
    if (!environmentId) {
      throw new Error('orcad_migration_dormant_workspace_session_close_intent_scope_invalid')
    }
    for (const intent of intents) {
      assertOwner(owns, intent.worktreeId)
      if (clientPageOwnerById.get(intent.browserPageId) !== intent.worktreeId) {
        throw new Error('orcad_migration_dormant_workspace_session_close_intent_scope_invalid')
      }
      const key = `${environmentId}\0${intent.browserPageId}\0${intent.worktreeId}`
      addUniqueSessionId(closeIntentKeys, key)
    }
  }
}

/** Rollout-era sessions may hold terminal tabs only here; their layouts still need validation. */
function assertUnifiedTabs(session: WorkspaceSessionState, owns: OwnsKey): Set<string> {
  const unifiedTabIds = new Set<string>()
  const terminalTabIds = new Set<string>()
  for (const [ownerKey, tabs] of Object.entries(session.unifiedTabs ?? {})) {
    assertOwner(owns, ownerKey)
    for (const tab of tabs) {
      assertOwner(owns, tab.worktreeId)
      if (tab.contentType === 'terminal') {
        terminalTabIds.add(tab.id)
        terminalTabIds.add(tab.entityId)
      }
      addUniqueSessionId(unifiedTabIds, tab.id)
      if (tab.executionHostId !== undefined && tab.executionHostId !== 'local') {
        throw new Error('orcad_migration_dormant_workspace_session_host_invalid')
      }
    }
  }
  return terminalTabIds
}

function assertTabGroups(session: WorkspaceSessionState, owns: OwnsKey): void {
  const tabGroupIds = new Set<string>()
  for (const [ownerKey, groups] of Object.entries(session.tabGroups ?? {})) {
    assertOwner(owns, ownerKey)
    groups.forEach((group) => {
      assertOwner(owns, group.worktreeId)
      addUniqueSessionId(tabGroupIds, group.id)
    })
  }
}

function assertTerminalLayouts(
  session: WorkspaceSessionState,
  terminalTabIds: ReadonlySet<string>
): void {
  for (const [tabId, layout] of Object.entries(session.terminalLayoutsByTabId)) {
    if (
      !terminalTabIds.has(tabId) ||
      hasEntries(layout.ptyIdsByLeafId) ||
      hasEntries(layout.buffersByLeafId)
    ) {
      throw new Error('orcad_migration_dormant_workspace_session_layout_invalid')
    }
  }
}

function assertFocus(
  session: WorkspaceSessionState,
  owns: OwnsKey,
  repositoryIds: ReadonlySet<string>,
  terminalTabIds: ReadonlySet<string>
): void {
  if (session.activeRepoId !== null && !repositoryIds.has(session.activeRepoId)) {
    throw new Error('orcad_migration_dormant_workspace_session_focus_scope_invalid')
  }
  if (session.activeWorktreeId !== null) {
    assertOwner(owns, session.activeWorktreeId)
  }
  if (session.activeWorkspaceKey != null) {
    assertOwner(owns, session.activeWorkspaceKey)
  }
  if ((session.activeWorkspaceExecutionHostId ?? 'local') !== 'local') {
    throw new Error('orcad_migration_dormant_workspace_session_host_invalid')
  }
  if (session.activeTabId !== null && !terminalTabIds.has(session.activeTabId)) {
    throw new Error('orcad_migration_dormant_workspace_session_focus_scope_invalid')
  }
}

function assertSleepingAgents(
  session: WorkspaceSessionState,
  owns: OwnsKey,
  terminalTabIds: ReadonlySet<string>
): void {
  for (const record of Object.values(session.sleepingAgentSessionsByPaneKey ?? {})) {
    assertOwner(owns, record.worktreeId)
    if (
      record.connectionId != null ||
      ('automaticResumeBlockedBy' in record && record.automaticResumeBlockedBy !== undefined)
    ) {
      throw new Error('orcad_migration_dormant_workspace_session_agent_authority_invalid')
    }
    if (
      (record.origin === 'quit' || record.origin === 'live') &&
      !paneBelongsToTerminalLayout(record, session, terminalTabIds)
    ) {
      throw new Error('orcad_migration_dormant_workspace_session_agent_pane_invalid')
    }
  }
}

function assertNoLiveOrClientState(session: WorkspaceSessionState): void {
  if (
    (session.activeWorktreeIdsOnShutdown?.length ?? 0) > 0 ||
    (session.activeConnectionIdsAtShutdown?.length ?? 0) > 0 ||
    hasEntries(session.remoteSessionIdsByTabId) ||
    hasEntries(session.terminalPtyIncarnationsByPaneKey)
  ) {
    throw new Error('orcad_migration_dormant_workspace_session_live_or_client_state_invalid')
  }
}

function hasEntries(record: object | undefined): boolean {
  return Object.keys(record ?? {}).length > 0
}

function assertOwnerRecordKeys(
  owns: OwnsKey,
  records: (Record<string, unknown> | undefined)[]
): void {
  for (const record of records) {
    Object.keys(record ?? {}).forEach((ownerKey) => assertOwner(owns, ownerKey))
  }
}

function assertOwner(owns: OwnsKey, ownerKey: string): void {
  if (!owns(ownerKey)) {
    throw new Error('orcad_migration_dormant_workspace_session_scope_invalid')
  }
}

function addUniqueSessionId(ids: Set<string>, id: string): void {
  assertUnclaimedSessionId(ids, id)
  ids.add(id)
}

function addUniqueSessionOwner(owners: Map<string, string>, id: string, ownerKey: string): void {
  assertUnclaimedSessionId(owners, id)
  owners.set(id, ownerKey)
}

function assertUnclaimedSessionId(claimed: { has: (id: string) => boolean }, id: string): void {
  if (claimed.has(id)) {
    throw new Error('orcad_migration_dormant_workspace_session_identity_duplicate')
  }
}
