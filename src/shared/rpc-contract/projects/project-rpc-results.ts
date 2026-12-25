import type { FolderWorkspaceCreateResult } from '../../folder-workspaces/folder-workspace-create'
import type { FolderWorkspacePathStatus } from '../../folder-workspaces/folder-workspace-path-status'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import type { GroupHookCheckResult } from '../../project/groups/project-group-hooks'
import type { ExistingCheckoutSuggestion } from '../../project/host-setup/existing-checkout-suggestions'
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
  ProjectSecretBindingSummary,
  ProjectSecretCheckEntry
} from '../../project/secrets/project-secret-types'
import type {
  CatalogIconReply,
  DeferredCatalogIcons
} from '../../repository/appearance/deferred-catalog-icons'
import type { Repo } from '../../repository/repo-types'

export type ProjectSecretsReadinessResponse = {
  ready: boolean
  entries: ProjectSecretCheckEntry[]
  protectionGap: string | null
}

export type ProjectRpcResults = {
  'folderWorkspace.create': FolderWorkspaceCreateResult
  'folderWorkspace.getPathStatus': { status: FolderWorkspacePathStatus }
  'folderWorkspace.list': { folderWorkspaces: FolderWorkspace[] }
  'folderWorkspace.update': { folderWorkspace: FolderWorkspace | null }
  'project.checkSecretsReadiness': ProjectSecretsReadinessResponse
  'project.deleteSecretBinding': { deleted: boolean }
  'project.list': { projects: Project[] } & DeferredCatalogIcons
  'project.listSecretBindings': { bindings: ProjectSecretBindingSummary[] }
  'project.readInlineIcons': CatalogIconReply
  'project.setSecretBinding': { binding: ProjectSecretBindingSummary }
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
  'projectHostSetup.create': { result: ProjectHostSetupCreateResult }
  'projectHostSetup.delete': { result: ProjectHostSetupDeleteResult }
  'projectHostSetup.findExistingCheckouts': { suggestions: ExistingCheckoutSuggestion[] }
  'projectHostSetup.list': { setups: ProjectHostSetup[] }
  'projectHostSetup.setupExistingFolder': { result: ProjectHostSetupResult }
  'projectHostSetup.update': { result: ProjectHostSetupUpdateResult }
}
