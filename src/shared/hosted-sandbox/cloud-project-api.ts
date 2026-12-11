// `window.api.orcaCloudProjects`: a desktop Project's Orca Cloud host (projects on Orca Cloud, P1).
// Main holds the token, the link (`Project.cloudTarget`) and the sync; the renderer sees names and
// "has a value", never a variable's value.
import type {
  OrcaCloudEnvironmentError,
  OrcaCloudEnvironmentResult
} from './hosted-environment-api'
import type { CloudProjectVariable, CloudProjectVariableScope } from './cloud-project-wire'
import type { OrcaCloudProjectRefusal } from '../project/cloud/project-cloud-link'

export type OrcaCloudProjectResult<T> = OrcaCloudEnvironmentResult<T>
export type OrcaCloudProjectError = OrcaCloudEnvironmentError
export type { CloudProjectVariable }

export type OrcaCloudProjectSyncState =
  | { state: 'in-sync' }
  /** The desktop has changes Cloud doesn't; `error` when the last try failed. */
  | { state: 'pending'; error?: OrcaCloudProjectError }
  /** Only owners and admins can change the Cloud project; members use it as it is. */
  | { state: 'read-only' }

export type OrcaCloudProjectStatus =
  /** `linkedProjectId` when the project was linked before it stopped fitting (e.g. a second repo). */
  | { state: 'refused'; refusal: OrcaCloudProjectRefusal; linkedProjectId?: string }
  | {
      state: 'unlinked'
      /** An existing Cloud project with the same repository that turning it on would link. */
      match: { id: string; name: string } | null
      canAdmin: boolean
    }
  | {
      state: 'linked'
      project: { id: string; name: string; repos: string[] }
      canAdmin: boolean
      sync: OrcaCloudProjectSyncState
      /** Desktop variables Orca Cloud refuses; they stay on this computer. */
      localOnlyNames: string[]
    }
  /** Linked, but the Cloud project is gone (deleted, or this account is another team). */
  | { state: 'missing'; projectId: string }

export type OrcaCloudProjectVariables = {
  variables: CloudProjectVariable[]
  canWriteProject: boolean
  /** Which scopes the caller may write; absent from an older main, read as project only. */
  canWrite?: { project: boolean; personal: boolean; thread: boolean }
}

/** Where a value is written. Absent: project (shared), as before scopes reached the desktop.
 *  `thread` names the one Cloud workspace (`sandboxId`, sbx_…) it applies to. */
export type OrcaCloudVariableTarget = { scope: CloudProjectVariableScope; sandboxId?: string }

/** A Cloud workspace made from a linked project: where a value asked for there can be saved. */
export type OrcaCloudWorkspaceTarget = {
  /** The desktop project, as setVariable takes it. */
  projectId: string
  sandboxId: string
  canWrite: { project: boolean; personal: boolean; thread: boolean }
}

export type OrcaCloudProjectsApi = {
  /** Orca Cloud is set up in this build and the control plane serves Cloud projects. */
  isAvailable: () => Promise<boolean>
  /** The control plane also runs multi-repo projects (every repo cloned at boot); behind its flag. */
  multiRepoAvailable: () => Promise<boolean>
  status: (projectId: string) => Promise<OrcaCloudProjectResult<OrcaCloudProjectStatus>>
  /** Creates the Cloud project, or links the existing one for the same repository, then syncs. */
  link: (projectId: string) => Promise<OrcaCloudProjectResult<OrcaCloudProjectStatus>>
  /** Forgets the link on this desktop; the Cloud project and its values stay. */
  unlink: (projectId: string) => Promise<OrcaCloudProjectResult<OrcaCloudProjectStatus>>
  sync: (projectId: string) => Promise<OrcaCloudProjectResult<OrcaCloudProjectStatus>>
  variables: (projectId: string) => Promise<OrcaCloudProjectResult<OrcaCloudProjectVariables>>
  /** Project scope unless `target` says otherwise. The value goes straight to Orca Cloud; nothing
   *  keeps or logs it here. */
  setVariable: (
    projectId: string,
    name: string,
    value: string,
    target?: OrcaCloudVariableTarget
  ) => Promise<OrcaCloudProjectResult<{ name: string }>>
  removeVariable: (
    projectId: string,
    name: string,
    target?: OrcaCloudVariableTarget
  ) => Promise<OrcaCloudProjectResult<{ name: string }>>
  /** Null data when the workspace isn't the caller's own unshared workspace of a linked project. */
  workspaceTarget: (
    runtimeEnvironmentId: string,
    worktreeId: string
  ) => Promise<OrcaCloudProjectResult<OrcaCloudWorkspaceTarget | null>>
}
