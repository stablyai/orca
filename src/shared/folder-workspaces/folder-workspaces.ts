import { getFolderWorkspaceHostIdentity } from './folder-workspace-worktree'
import type { FolderWorkspace } from './folder-workspace-types'
import type { ProjectGroup } from '../project/groups/project-group-types'
import { isTuiAgent } from '../agent-launch/catalog/tui-agent-config'
import { normalizeStoredTaskSourceContext } from '../work-items/task-source-context'
import { normalizeWorkspaceLinkedItem } from '../workspace-attachments/workspace-linked-item'
import { isWorkspaceLinkedItemSourceContextMatch } from '../workspace-attachments/workspace-linked-item-source-context'
import { normalizeWorkspaceCreatorProvenance } from '../workspace/identity/workspace-creator-provenance'
import { getWorkspaceAttachments } from '../workspace-attachments/workspace-attachments'
import { isSmartTier } from '../sidebar-list/sorting/sort-stamps'
import { normalizeOrcadRetainedMarker } from '../remote-runtime/orcad-lifecycle/orcad-retained-marker'
import type { OrchestrationWorkspaceProvenance, WorkspaceBotOwner } from '../worktree/types'

function normalizeWorkspaceBotOwner(value: unknown): WorkspaceBotOwner | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    !('installationId' in value) ||
    !('botId' in value) ||
    !('how' in value)
  ) {
    return undefined
  }
  const { installationId, botId, how } = value
  if (
    typeof installationId !== 'string' ||
    installationId.trim().length === 0 ||
    typeof botId !== 'string' ||
    botId.trim().length === 0 ||
    (how !== 'created' && how !== 'handed-over')
  ) {
    return undefined
  }
  const placement =
    'placement' in value && value.placement === 'top-level'
      ? { placement: 'top-level' as const }
      : {}
  const released = 'released' in value && value.released === true ? { released: true as const } : {}
  const originChatSessionId =
    'originChatSessionId' in value &&
    typeof value.originChatSessionId === 'string' &&
    value.originChatSessionId.trim().length > 0
      ? { originChatSessionId: value.originChatSessionId.trim() }
      : {}
  return { installationId, botId, how, ...placement, ...released, ...originChatSessionId }
}

function normalizeOrchestrationProvenance(
  value: unknown
): OrchestrationWorkspaceProvenance | undefined {
  if (!value || typeof value !== 'object' || !('taskId' in value)) {
    return undefined
  }
  const taskId = typeof value.taskId === 'string' ? value.taskId.trim() : ''
  if (!taskId) {
    return undefined
  }
  const run =
    'orchestrationRunId' in value && typeof value.orchestrationRunId === 'string'
      ? value.orchestrationRunId.trim()
      : ''
  return run ? { taskId, orchestrationRunId: run } : { taskId }
}

export function normalizeFolderWorkspaceName(
  name: string | null | undefined,
  fallback = 'Untitled workspace'
): string {
  const trimmed = typeof name === 'string' ? name.trim() : ''
  return trimmed.length > 0 ? trimmed : fallback
}

function normalizeFolderStatus({
  workspaceStatus,
  workspaceStatusRevision,
  workspaceStatusMoveId
}: Partial<FolderWorkspace>) {
  return {
    ...(typeof workspaceStatus === 'string' && workspaceStatus.trim().length > 0
      ? { workspaceStatus }
      : {}),
    ...(Number.isSafeInteger(workspaceStatusRevision) && (workspaceStatusRevision ?? 0) > 0
      ? { workspaceStatusRevision }
      : {}),
    ...(typeof workspaceStatusMoveId === 'string' ? { workspaceStatusMoveId } : {})
  }
}

export function normalizeFolderWorkspaces(
  value: unknown,
  projectGroups: readonly ProjectGroup[]
): FolderWorkspace[] {
  if (!Array.isArray(value)) {
    return []
  }
  const groupsById = new Map(projectGroups.map((group) => [group.id, group]))

  const workspaces: FolderWorkspace[] = []
  const seen = new Set<string>()
  for (const candidate of value) {
    if (!candidate || typeof candidate !== 'object') {
      continue
    }
    const raw = candidate as Partial<FolderWorkspace>
    if (
      typeof raw.id !== 'string' ||
      raw.id.trim().length === 0 ||
      typeof raw.projectGroupId !== 'string'
    ) {
      continue
    }
    const group = groupsById.get(raw.projectGroupId)
    const projectId =
      typeof raw.projectId === 'string' && raw.projectId.trim().length > 0
        ? raw.projectId
        : undefined
    if (!group && !projectId) {
      continue
    }
    const folderPath =
      typeof raw.folderPath === 'string' && raw.folderPath.trim().length > 0
        ? raw.folderPath
        : group?.parentPath
    if (!folderPath) {
      continue
    }
    const connectionId =
      typeof raw.connectionId === 'string' || raw.connectionId === null
        ? raw.connectionId
        : (group?.connectionId ?? null)
    const identity = getFolderWorkspaceHostIdentity({
      id: raw.id,
      connectionId: connectionId ?? group?.connectionId
    })
    if (seen.has(identity)) {
      continue
    }
    seen.add(identity)
    const now = Date.now()
    const linkedTask = normalizeWorkspaceLinkedItem(raw.linkedTask)
    const linkedTaskSourceContext = normalizeStoredTaskSourceContext(raw.linkedTaskSourceContext)
    const creatorProvenance = normalizeWorkspaceCreatorProvenance(raw.creatorProvenance)
    const orchestrationProvenance = normalizeOrchestrationProvenance(raw.orchestrationProvenance)
    const botOwner = normalizeWorkspaceBotOwner(raw.botOwner)
    const orcadRetained = normalizeOrcadRetainedMarker(raw.orcadRetained)
    // Do not persist fetch-time executionHostId: it may name an unowned runtime authority and lacks a generation fence.
    // connectionId is the durable pin main projects from.
    workspaces.push({
      id: raw.id,
      projectGroupId: raw.projectGroupId,
      ...(projectId ? { projectId } : {}),
      ...(Array.isArray(raw.taskFolderMembers) ? { taskFolderMembers: raw.taskFolderMembers } : {}),
      ...(Array.isArray(raw.taskFolderExtraRoots)
        ? { taskFolderExtraRoots: raw.taskFolderExtraRoots }
        : {}),
      name: normalizeFolderWorkspaceName(raw.name),
      folderPath,
      connectionId,
      ...(creatorProvenance ? { creatorProvenance } : {}),
      ...(orchestrationProvenance ? { orchestrationProvenance } : {}),
      ...(botOwner ? { botOwner } : {}),
      linkedTask,
      ...(raw.linkedItems !== undefined
        ? {
            linkedItems: getWorkspaceAttachments({
              linkedItems: raw.linkedItems,
              linkedWorkItem: linkedTask,
              linkedTaskSourceContext
            })
          }
        : {}),
      linkedTaskSourceContext: isWorkspaceLinkedItemSourceContextMatch(
        linkedTask,
        linkedTaskSourceContext
      )
        ? linkedTaskSourceContext
        : null,
      comment: typeof raw.comment === 'string' ? raw.comment : '',
      isArchived: raw.isArchived === true,
      isUnread: raw.isUnread === true,
      isPinned: raw.isPinned === true,
      sortOrder:
        typeof raw.sortOrder === 'number' && Number.isFinite(raw.sortOrder) ? raw.sortOrder : now,
      ...(typeof raw.manualOrder === 'number' && Number.isFinite(raw.manualOrder)
        ? { manualOrder: raw.manualOrder }
        : {}),
      ...normalizeFolderStatus(raw),
      ...(isTuiAgent(raw.createdWithAgent) ? { createdWithAgent: raw.createdWithAgent } : {}),
      ...(typeof raw.pendingFirstAgentMessageRename === 'boolean'
        ? { pendingFirstAgentMessageRename: raw.pendingFirstAgentMessageRename }
        : {}),
      ...(typeof raw.firstAgentMessageRenameError === 'string'
        ? { firstAgentMessageRenameError: raw.firstAgentMessageRenameError }
        : raw.firstAgentMessageRenameError === null
          ? { firstAgentMessageRenameError: null }
          : {}),
      lastActivityAt:
        typeof raw.lastActivityAt === 'number' && Number.isFinite(raw.lastActivityAt)
          ? raw.lastActivityAt
          : 0,
      ...(isSmartTier(raw.smartTier) &&
      typeof raw.smartAt === 'number' &&
      Number.isFinite(raw.smartAt)
        ? { smartTier: raw.smartTier, smartAt: raw.smartAt }
        : {}),
      ...(typeof raw.lastTerminalUseAt === 'number' && Number.isFinite(raw.lastTerminalUseAt)
        ? { lastTerminalUseAt: raw.lastTerminalUseAt }
        : {}),
      createdAt:
        typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now,
      updatedAt:
        typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : now,
      // Legacy #14112 builds stored notes inline; canonical storage is PersistedState.folderWorkspaceDiffComments.
      ...(Array.isArray(raw.diffComments) ? { diffComments: raw.diffComments } : {}),
      // Entries are validated where they are read (external-conversation-links.ts).
      ...(Array.isArray(raw.externalConversations)
        ? { externalConversations: raw.externalConversations }
        : {}),
      ...(orcadRetained ? { orcadRetained } : {})
    })
  }
  return workspaces.sort(
    (left, right) => right.sortOrder - left.sortOrder || left.name.localeCompare(right.name)
  )
}
