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

/** Supply missing project links: GitHub projects stamp upstream; remote-keyed projects record matching remotes not yet probed after cloning. */
export function resolveImportedFolderProjectLink(
  folder: Pick<Repo, 'id' | 'upstream' | 'repoIcon' | 'gitRemoteIdentity'>,
  projectId: string,
  providerIdentity: ProjectProviderIdentity | undefined
): Pick<Repo, 'upstream'> | Pick<Repo, 'gitRemoteIdentity'> {
  if (providerIdentity && getProjectIdForProviderIdentity(providerIdentity) === projectId) {
    assertImportedFolderRemoteMatchesProject(folder, providerIdentity)
    // A folder whose origin already names the project links by remote identity; stamping upstream
    // here would record the repo as a fork of itself (#74139).
    const folderIdentity = getGitRemoteProviderIdentity(folder)
    if (folderIdentity && sameOwnerAndRepo(folderIdentity, providerIdentity)) {
      // An SSH alias remote (github-work) still projects to the selected host; returning only the
      // remote drops the alias from the key and fails the caller's final key check. Full-key
      // matches return just the remote; the fallback keeps host evidence the projection used.
      const currentId = getProjectIdentityKey(folder)
      if (currentId === projectId) {
        return { gitRemoteIdentity: folder.gitRemoteIdentity }
      }
      // Clear stale identity evidence the projection would otherwise prefer (a leftover upstream
      // naming another repo, or a legacy repoIcon match): this folder's origin names the project.
      const clearsUpstream = folder.upstream !== undefined && currentId !== projectId
      return {
        gitRemoteIdentity: folder.gitRemoteIdentity,
        ...(clearsUpstream
          ? {
              upstream: null,
              ...(folder.repoIcon?.type === 'image' && folder.repoIcon.source === 'github'
                ? { repoIcon: null }
                : {})
            }
          : {
              upstream: {
                owner: providerIdentity.owner,
                repo: providerIdentity.repo,
                ...(providerIdentity.host ? { host: providerIdentity.host } : {})
              }
            })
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
