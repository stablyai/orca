import {
  GIT_REMOTE_PROJECT_ID_PREFIX,
  getGitRemoteProviderIdentity,
  getProjectIdForProviderIdentity,
  getProjectIdentityKey,
  isRepoKeyedProjectId
} from './project-host-setup-projection'
import type {
  Project,
  ProjectHostSetupExistingFolderArgs,
  ProjectProviderIdentity
} from '../project-types'
import { githubAvatarIcon, sanitizeRepoIcon } from '../../repository/appearance/repo-icon'
import type { Repo } from '../../repository/repo-types'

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
  if (folder.linkedFolderProjectId && folder.linkedFolderProjectId !== args.projectId) {
    throw new Error('This folder is already linked to another project.')
  }
  if (args.kind !== 'folder' || !isRepoKeyedProjectId(args.projectId)) {
    return undefined
  }
  // Re-running setup for the project's own registration must not pin it.
  if (getProjectIdentityKey(folder) === args.projectId) {
    return folder.linkedFolderProjectId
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

/** Supply missing project links: GitHub projects stamp upstream unless origin names them and the folder is known not to be a fork; remote-keyed projects record matching remotes not yet probed after cloning. */
export function resolveImportedFolderProjectLink(
  folder: Pick<Repo, 'id' | 'upstream' | 'repoIcon' | 'gitRemoteIdentity'>,
  projectId: string,
  providerIdentity: ProjectProviderIdentity | undefined
): Pick<Partial<Repo>, 'upstream' | 'gitRemoteIdentity' | 'repoIcon'> {
  if (providerIdentity && getProjectIdForProviderIdentity(providerIdentity) === projectId) {
    assertImportedFolderRemoteMatchesProject(folder, providerIdentity)
    const remoteIdentity = getGitRemoteProviderIdentity(folder)
    // Only a null upstream rules out a fork; an unknown or saved parent keeps the stamp so its key stays put.
    if (
      folder.upstream === null &&
      folder.gitRemoteIdentity?.remoteName !== 'upstream' &&
      remoteIdentity &&
      getProjectIdForProviderIdentity(remoteIdentity) === projectId
    ) {
      const originLink = {
        gitRemoteIdentity: folder.gitRemoteIdentity,
        upstream: null,
        // A GitHub avatar outranks the remote in the projection, so a stale one must follow it.
        ...(folder.repoIcon?.type === 'image' && folder.repoIcon.source === 'github'
          ? { repoIcon: sanitizeRepoIcon(githubAvatarIcon(providerIdentity)) }
          : {})
      }
      // The store shortens long avatar labels, which would then name another project.
      if (getProjectIdentityKey({ ...folder, ...originLink }) === projectId) {
        return originLink
      }
    }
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
