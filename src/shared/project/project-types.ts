import type { ExecutionHostId } from '../execution-host/execution-host'
import type { RepoIcon } from '../repository/appearance/repo-icon'
import type { GitRemoteIdentity } from '../git/remotes/git-remote-identity'
import type { LocalWindowsRuntimePreference } from '../execution-host/project-runtime-preference'
import type { RepoHookSettings } from '../workspace-setup/orca-yaml-hook-types'
import type { RepoSourceControlAiOverrides } from '../source-control/ai/settings/source-control-ai-settings-types'
import type { Repo, RepoKind } from '../repository/repo-types'
import type { ProjectHostSetupTarget } from './host-setup/project-host-setup-target'
import type { ProjectConfig, ProjectMember } from './project-config-types'
import type { ProjectCloudTarget } from './cloud/project-cloud-target-types'

export type {
  ProjectCloudExternalVaultConfig,
  ProjectCloudMachineSize,
  ProjectCloudSecretProviderMode,
  ProjectCloudTarget
} from './cloud/project-cloud-target-types'

export type {
  ProjectAgentDefaults,
  ProjectAwsSecretsManagerConnector,
  ProjectConfig,
  ProjectConfigSource,
  ProjectMcpServerEntry,
  ProjectMcpServerOverride,
  ProjectMember,
  ProjectMemberKind,
  ProjectOnePasswordConnector,
  ProjectSecretConnectorsConfig,
  ProjectSecretDeclaration,
  ProjectSecretStage
} from './project-config-types'

export type ProjectProviderIdentity = {
  provider: 'github'
  owner: string
  repo: string
  host?: string
}

export type Project = {
  id: string
  displayName: string
  badgeColor: string
  repoIcon?: RepoIcon | null
  kind?: RepoKind
  /** Short uppercase prefix for workspace/thread references (e.g. ORCA). */
  shortCode?: string
  /** True for user-created standalone (repoless or multi-member) projects that survive repo projection sync. */
  isStandalone?: boolean
  /** Ordered catalog of 0..N git repos or non-git folders belonging to this project. */
  members?: ProjectMember[]
  /** Portable project-level configuration overrides (never holds raw secret values). */
  config?: ProjectConfig
  /** Optional Orca Cloud execution target configuration (replaces standalone Cloud environments/projects). */
  cloudTarget?: ProjectCloudTarget
  /** User-authored reusable labels for this project; omitted until first set, then `[]` when cleared. */
  tags?: string[]
  /** Monotonic timestamp of the latest portable config/member edit for field-wise cross-host merge. */
  configUpdatedAt?: number
  /** Timestamp of the latest tag edit, so tag merges ignore unrelated portable edits and hosts that omit `tags`. */
  tagsUpdatedAt?: number
  providerIdentity?: ProjectProviderIdentity
  gitRemoteIdentity?: GitRemoteIdentity
  /** Local Windows projects inherit the global runtime default unless this override is set. */
  localWindowsRuntimePreference?: LocalWindowsRuntimePreference
  sourceRepoIds: string[]
  createdAt: number
  updatedAt: number
}

export type ProjectCreateArgs = {
  id?: string
  displayName: string
  badgeColor?: string
  repoIcon?: RepoIcon | null
  shortCode?: string
  members?: ProjectMember[]
  config?: ProjectConfig
}

export type ProjectUpdateArgs = {
  projectId: string
  updates: Partial<
    Pick<
      Project,
      | 'displayName'
      | 'badgeColor'
      | 'repoIcon'
      | 'shortCode'
      | 'members'
      | 'config'
      | 'tags'
      | 'localWindowsRuntimePreference'
    >
  >
}

export type ProjectHostSetupState = 'ready' | 'not-set-up' | 'setting-up' | 'error' | 'unsupported'
export type ProjectHostSetupMethod =
  | 'legacy-repo'
  | 'imported-existing-folder'
  | 'cloned'
  | 'provisioned'
export type RepoProjectHostSetupMethod = Extract<
  ProjectHostSetupMethod,
  'imported-existing-folder' | 'cloned'
>

export type ProjectHostSetup = {
  id: string
  projectId: string
  /** Optional ProjectMember.id when a multi-member project has multiple setups on the same host. */
  memberId?: string
  hostId: ExecutionHostId
  repoId: string
  path: string
  displayName: string
  kind?: RepoKind
  connectionId?: string | null
  executionHostId?: ExecutionHostId | null
  /** Renderer projection of the paired runtime that owns this setup's transport. */
  runtimeOwnerEnvironmentId?: string
  worktreeBasePath?: string
  hookSettings?: RepoHookSettings
  gitUsername?: string
  setupState: ProjectHostSetupState
  setupMethod: ProjectHostSetupMethod
  sourceControlAi?: RepoSourceControlAiOverrides
  createdAt: number
  updatedAt: number
}

export type ProjectHostSetupExistingFolderArgs = {
  projectId: string
  projectProviderIdentity?: ProjectProviderIdentity
  hostId: ExecutionHostId
  path: string
  kind?: RepoKind
  displayName?: string
  setupMethod?: RepoProjectHostSetupMethod
}

export type ProjectHostSetupCreateArgs = {
  projectId: string
  memberId?: string
  hostId: ExecutionHostId
  setupId?: string
  path?: string
  kind?: RepoKind
  displayName?: string
  worktreeBasePath?: string
  gitUsername?: string
  setupState?: ProjectHostSetupState
  setupMethod?: Exclude<ProjectHostSetupMethod, 'legacy-repo'>
}

export type ProjectHostSetupCloneArgs = {
  projectId: string
  projectProviderIdentity?: ProjectProviderIdentity
  hostId: ExecutionHostId
  url: string
  destination: string
  /** Folder created under destination; defaults to the repository name from the URL. */
  folderName?: string
  displayName?: string
}

export type ProjectHostSetupUpdateArgs = ProjectHostSetupTarget & {
  updates: Partial<
    Pick<
      ProjectHostSetup,
      | 'displayName'
      | 'path'
      | 'worktreeBasePath'
      | 'setupState'
      | 'setupMethod'
      | 'gitUsername'
      | 'kind'
    >
  > & {
    /** Bind the existing source setup only if it still belongs to this folder project. */
    pinFolderProjectId?: string
  }
}

export type ProjectHostSetupDeleteArgs = ProjectHostSetupTarget & {
  /** `false` refuses while the project has live terminals or workspace metadata; absent skips the check. */
  force?: boolean
}

export type ProjectHostSetupResult = {
  project: Project
  setup: ProjectHostSetup
  repo: Repo
}

export type ProjectHostSetupCreateResult = {
  project: Project
  setup: ProjectHostSetup
}

export type ProjectHostSetupUpdateResult = {
  project: Project
  setup: ProjectHostSetup
  repo?: Repo
}

export type ProjectHostSetupDeleteResult = {
  project: Project
  setup: ProjectHostSetup
  repo?: Repo
}
