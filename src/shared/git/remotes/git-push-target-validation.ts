import type { GitPushTarget } from '../../worktree/types'
import { getPublicForgeProviderForHost } from './public-forge-host'

const SAFE_REMOTE_NAME_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
// Host-agnostic so GHES fork URLs pass; remote add gates the host separately (see isKnownPushTargetHost).
const REMOTE_HOST_LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?'
const REMOTE_HOST = `${REMOTE_HOST_LABEL}(?:\\.${REMOTE_HOST_LABEL})*`
const OWNER_REPO_PATH = '[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+\\.git'
const GITHUB_CLONE_URL = new RegExp(
  `^https:\\/\\/${REMOTE_HOST}(?::[0-9]{1,5})?\\/${OWNER_REPO_PATH}$`
)
const GITHUB_SSH_URL = new RegExp(`^git@${REMOTE_HOST}:${OWNER_REPO_PATH}$`)
const PROJECT_PATH = '([A-Za-z0-9_.\\/-]+)\\.git$'
const GITLAB_PROJECT_URLS = [
  new RegExp(`^https:\\/\\/(${REMOTE_HOST})(?::[0-9]{1,5})?\\/${PROJECT_PATH}`),
  new RegExp(`^ssh:\\/\\/git@(${REMOTE_HOST})(?::[0-9]{1,5})?\\/${PROJECT_PATH}`),
  new RegExp(`^git@(${REMOTE_HOST}):${PROJECT_PATH}`)
]
const GITLAB_PATH_SEGMENT = /^(?!-)(?!\.{1,2}$)[A-Za-z0-9_.-]+$/
// A top-level group, GitLab's limit of 20 levels of subgroups, and the project.
const MAX_GITLAB_PATH_SEGMENTS = 22

function assertString(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') {
    throw new Error(`Invalid PR push target ${name}.`)
  }
}

function isSafeGitRemoteName(remoteName: string): boolean {
  if (remoteName.length === 0 || remoteName.length > 100) {
    return false
  }
  return remoteName.split('/').every((segment) => {
    // Slash-separated remotes still need concrete segments to prevent persisted push targets smuggling traversal.
    return (
      segment !== '' &&
      segment !== '.' &&
      segment !== '..' &&
      SAFE_REMOTE_NAME_SEGMENT.test(segment)
    )
  })
}

export function isSafePushTargetRemoteUrl(remoteUrl: string): boolean {
  return GITHUB_CLONE_URL.test(remoteUrl) || GITHUB_SSH_URL.test(remoteUrl)
}

/** Also takes subgroups and `ssh://` with a port, except on a host known to be another forge. */
export function isSafeGitLabRemoteUrl(remoteUrl: string): boolean {
  for (const pattern of GITLAB_PROJECT_URLS) {
    const [, host, path] = pattern.exec(remoteUrl) ?? []
    if (host && path) {
      const forge = getPublicForgeProviderForHost(host)
      const segments = path.split('/')
      return (
        (forge === null || forge === 'gitlab') &&
        segments.length >= 2 &&
        segments.length <= MAX_GITLAB_PATH_SEGMENTS &&
        segments.every((segment) => GITLAB_PATH_SEGMENT.test(segment))
      )
    }
  }
  return false
}

export function assertValidGitPushTarget(target: unknown): asserts target is GitPushTarget {
  if (typeof target !== 'object' || target === null) {
    throw new Error('Invalid PR push target.')
  }
  const candidate = target as Record<string, unknown>
  assertString(candidate.remoteName, 'remote name')
  assertString(candidate.branchName, 'branch name')
  if (!isSafeGitRemoteName(candidate.remoteName)) {
    throw new Error(`Invalid git remote name: ${candidate.remoteName}`)
  }
  if (!candidate.branchName || candidate.branchName.startsWith('-')) {
    throw new Error(`Invalid git branch name: ${candidate.branchName}`)
  }
  if (candidate.remoteUrl !== undefined) {
    assertString(candidate.remoteUrl, 'remote URL')
    if (
      !isSafePushTargetRemoteUrl(candidate.remoteUrl) &&
      !isSafeGitLabRemoteUrl(candidate.remoteUrl)
    ) {
      throw new Error('Invalid PR push target remote URL.')
    }
  }
  if (candidate.localBranchName !== undefined) {
    assertString(candidate.localBranchName, 'local branch name')
  }
}
