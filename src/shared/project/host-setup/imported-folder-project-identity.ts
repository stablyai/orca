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
import {
  githubAvatarIcon,
  refreshedGitHubAvatar,
  sanitizeRepoIcon
} from '../../repository/appearance/repo-icon'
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

export function importedFolderOriginNamesProject(
  folder: Pick<Repo, 'gitRemoteIdentity'>,
  projectId: string
): boolean {
  const identity = getGitRemoteProviderIdentity(folder)
  return (
    folder.gitRemoteIdentity?.remoteName !== 'upstream' &&
    identity !== null &&
    getProjectIdForProviderIdentity(identity) === projectId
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

/** Supply missing project links: GitHub projects stamp upstream unless a fresh probe proved the origin is the project and not a fork (a saved null upstream may describe an older origin); remote-keyed projects record matching remotes not yet probed after cloning. */
export function resolveImportedFolderProjectLink(
  folder: Pick<Repo, 'id' | 'upstream' | 'repoIcon' | 'gitRemoteIdentity'>,
  projectId: string,
  providerIdentity: ProjectProviderIdentity | undefined,
  originIsProvenNonFork: boolean
): Pick<Partial<Repo>, 'upstream' | 'gitRemoteIdentity' | 'repoIcon'> {
  if (providerIdentity && getProjectIdForProviderIdentity(providerIdentity) === projectId) {
    assertImportedFolderRemoteMatchesProject(folder, providerIdentity)
    if (originIsProvenNonFork) {
      const avatar = sanitizeRepoIcon(githubAvatarIcon(providerIdentity))
      const linked = {
        ...folder,
        upstream: null,
        // A GitHub avatar outranks the remote in the projection, so a stale one must follow it.
        repoIcon:
          folder.repoIcon?.type === 'image' && folder.repoIcon.source === 'github'
            ? avatar && refreshedGitHubAvatar(avatar, folder.repoIcon)
            : folder.repoIcon
      }
      // The backfill adds a missing avatar later, and a shortened label would name another project.
      const backfilled = { ...linked, repoIcon: linked.repoIcon ?? avatar }
      if ([linked, backfilled].every((row) => getProjectIdentityKey(row) === projectId)) {
        const { upstream, gitRemoteIdentity, repoIcon } = linked
        return { upstream, gitRemoteIdentity, ...(repoIcon ? { repoIcon } : {}) }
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
