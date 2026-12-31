import type { FolderWorkspaceCreateResult } from '../../folder-workspaces/folder-workspace-create'
import type { ProjectInfisicalConnector } from '../../project/project-config-types'
import type { FolderWorkspacePathStatus } from '../../folder-workspaces/folder-workspace-path-status'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import type { GroupHookCheckResult } from '../../project/groups/project-group-hooks'
import type {
  NestedRepoScanResult,
  ProjectGroup,
  ProjectGroupImportResult
} from '../../project/groups/project-group-types'
import type {
  Project,
  ProjectHostSetup,
  ProjectHostSetupCreateResult,
  ProjectHostSetupDeleteResult,
  ProjectHostSetupResult,
  ProjectHostSetupUpdateResult
} from '../../project/project-types'
import type {
  InfisicalHostAuthState,
  InfisicalConnectionResult,
  InfisicalMachineAuthStatus,
  ProjectSecretBindingSummary,
  ProjectSecretCheckEntry
} from '../../project/secrets/project-secret-types'
import type {
  CatalogIconReply,
  DeferredCatalogIcons
} from '../../repository/appearance/deferred-catalog-icons'
import type { Repo } from '../../repository/repo-types'
import type {
  ArchiveHookOverride,
  ArchiveHookSkipped
} from '../../worktree/removal/archive-hook-removal-gate'

export type ProjectSecretsReadinessResponse = {
  ready: boolean
  entries: ProjectSecretCheckEntry[]
  protectionGap: string | null
}

export type FolderWorkspaceDeleteResult = {
  deleted: boolean
  archiveHookOverride?: ArchiveHookOverride
  archiveHookSkipped?: ArchiveHookSkipped
  /** Replied on acceptance because the caller runs inside the target, as `worktree.rm` does. */
  removing?: true
  stopsCaller?: true
}

export type ProjectRpcResults = {
  'folderWorkspace.create': FolderWorkspaceCreateResult
  'folderWorkspace.delete': FolderWorkspaceDeleteResult
  'folderWorkspace.getPathStatus': { status: FolderWorkspacePathStatus }
  'folderWorkspace.list': { folderWorkspaces: FolderWorkspace[] }
  'folderWorkspace.show': { folderWorkspace: FolderWorkspace | null }
  'folderWorkspace.update': { folderWorkspace: FolderWorkspace | null }
  'project.checkSecretsReadiness': ProjectSecretsReadinessResponse
  'project.deleteSecretBinding': { deleted: boolean }
  'project.getInfisicalAuth': {
    state: InfisicalHostAuthState
    connector: ProjectInfisicalConnector | null
    connectorStamp: string
    machine?: InfisicalMachineAuthStatus
  }
  'project.list': { projects: Project[] } & DeferredCatalogIcons
  'project.listSecretBindings': { bindings: ProjectSecretBindingSummary[] }
  'project.readInlineIcons': CatalogIconReply
  'project.setInfisicalAuth': InfisicalHostAuthState
  'project.verifyInfisicalAuth': InfisicalConnectionResult
  'project.setSecretBinding': { binding: ProjectSecretBindingSummary }
  'project.syncInfisicalConnector': {
    connector: ProjectInfisicalConnector | null
    connectorStamp: string
    hasConnectorRevision: boolean
  } | null
  'project.update': { project: Project }
  'projectGroup.checkHooks': GroupHookCheckResult
  'projectGroup.create': { group: ProjectGroup }
  'projectGroup.delete': { deleted: boolean }
  'projectGroup.importNested': ProjectGroupImportResult
  'projectGroup.list': { groups: ProjectGroup[] }
  'projectGroup.moveProject': { repo: Repo }
  'projectGroup.scanNested': NestedRepoScanResult
  'projectGroup.update': { group: ProjectGroup | null }
  'projectGroup.updateMany': { groups: ProjectGroup[] | null }
  'projectHostSetup.clone': { result: ProjectHostSetupResult }
  'projectHostSetup.create': { result: ProjectHostSetupCreateResult }
  'projectHostSetup.delete': { result: ProjectHostSetupDeleteResult }
  'projectHostSetup.list': { setups: ProjectHostSetup[] }
  'projectHostSetup.setupExistingFolder': { result: ProjectHostSetupResult }
  'projectHostSetup.update': { result: ProjectHostSetupUpdateResult }
}
