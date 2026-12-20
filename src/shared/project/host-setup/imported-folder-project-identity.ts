import { azureSetupTransport } from './azure-setup-remote'
import {
  GIT_REMOTE_PROJECT_ID_PREFIX,
  getGitRemoteProviderIdentity,
  getProjectIdForProviderIdentity,
  getProjectIdentityKey,
  isRepoKeyedProjectId
} from './project-host-setup-projection'
import type {
  Project,
  ProjectHostSetupCloneArgs,
  ProjectHostSetupExistingFolderArgs,
  ProjectProviderIdentity
} from '../project-types'
import type { Repo } from '../../repository/repo-types'

/** The receiving host may not have a local record of the selected project yet. */
export function withSourceProjectIdentity<
  T extends ProjectHostSetupExistingFolderArgs | ProjectHostSetupCloneArgs
>(args: T, source: Project | undefined): T {
  const projectProviderIdentity = args.projectProviderIdentity ?? source?.providerIdentity
  const projectAzureTransport = args.projectId.startsWith(GIT_REMOTE_PROJECT_ID_PREFIX)
    ? azureSetupTransport(
        source?.gitRemoteIdentity,
        args.projectId.slice(GIT_REMOTE_PROJECT_ID_PREFIX.length)
      )
    : undefined
  return { ...args, projectProviderIdentity, projectAzureTransport }
}

function sameOwnerAndRepo(left: ProjectProviderIdentity, right: ProjectProviderIdentity): boolean {
  return (
    left.owner.toLowerCase() === right.owner.toLowerCase() &&
    left.repo.toLowerCase() === right.repo.toLowerCase()
  )
}

/** Stamping upstream is sound only without a usable GitHub remote; a different repository would be silently assigned to the wrong project (#30663). */
export function assertImportedFolderRemoteMatchesProject(
  folder: Pick<Repo, 'gitRemoteIdentity'>,
  projectIdentity: ProjectProviderIdentity
): void {
  const folderIdentity = getGitRemoteProviderIdentity(folder)
  // Host mismatches cannot disprove identity: SSH aliases such as github-work may resolve to the project’s host.
  if (!folderIdentity || sameOwnerAndRepo(folderIdentity, projectIdentity)) {
    return
  }
  const remoteName = folder.gitRemoteIdentity?.remoteName ?? 'origin'
  throw new Error(
    `Imported folder does not match the selected project: its Git remote "${remoteName}" points at ${folderIdentity.owner}/${folderIdentity.repo}, not ${projectIdentity.owner}/${projectIdentity.repo}. Choose the project that matches this folder. If the folder is a fork, add the project's repository as its "upstream" remote; if the repository was renamed, update the folder's remote URL.`
  )
}

export function resolveExplicitFolderLink(
  folder: Repo,
  args: ProjectHostSetupExistingFolderArgs,
  project: Project | undefined
): string | undefined {
  const azureId =
    folder.linkedAzureRemoteKey && `${GIT_REMOTE_PROJECT_ID_PREFIX}${folder.linkedAzureRemoteKey}`
  if (
    (folder.linkedFolderProjectId && folder.linkedFolderProjectId !== args.projectId) ||
    (azureId && azureId !== args.projectId && getProjectIdentityKey(folder) === azureId)
  ) {
    throw new Error('This folder is already linked to another project.')
  }
  if (args.kind !== 'folder' || !isRepoKeyedProjectId(args.projectId)) {
    return undefined
  }
  if (
    folder.kind !== 'folder' ||
    (project && project.kind !== 'folder') ||
    args.setupMethod === 'cloned'
  ) {
    throw new Error('A folder project must link to a folder on the selected host.')
  }
  const currentId = getProjectIdentityKey(folder)
  if (!isRepoKeyedProjectId(currentId)) {
    throw new Error('This folder is already linked to another project.')
  }
  return args.projectId
}

/** Supply missing project links: GitHub projects stamp upstream; remote-keyed projects record matching remotes not yet probed after cloning. */
export function resolveImportedFolderProjectLink(
  folder: Pick<Repo, 'id' | 'upstream' | 'repoIcon' | 'gitRemoteIdentity'>,
  projectId: string,
  providerIdentity: ProjectProviderIdentity | undefined
): Pick<Repo, 'upstream'> | Pick<Repo, 'gitRemoteIdentity'> {
  if (providerIdentity && getProjectIdForProviderIdentity(providerIdentity) === projectId) {
    assertImportedFolderRemoteMatchesProject(folder, providerIdentity)
    return {
      upstream: {
        owner: providerIdentity.owner,
        repo: providerIdentity.repo,
        ...(providerIdentity.host ? { host: providerIdentity.host } : {})
      }
    }
  }
  const remote = folder.gitRemoteIdentity
  if (
    remote &&
    // Why exact: SSH and HTTPS forms already share a canonical key, and projection keys on it.
    `${GIT_REMOTE_PROJECT_ID_PREFIX}${remote.canonicalKey}` === projectId
  ) {
    return { gitRemoteIdentity: remote }
  }
  const folderProjectId = getProjectIdentityKey(folder)
  // Host-local or identical ids give the caller no better project to choose.
  if (isRepoKeyedProjectId(folderProjectId) || folderProjectId === projectId) {
    throw new Error('Imported folder does not match the selected project identity.')
  }
  throw new Error(
    `Imported folder resolves to project "${folderProjectId}", not the selected project "${projectId}".`
  )
}
