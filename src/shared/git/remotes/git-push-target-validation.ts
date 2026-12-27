import type { GitPushTarget } from '../../worktree/types'

const SAFE_REMOTE_NAME_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
// Host-agnostic so GHES fork URLs pass; remote add gates the host separately (see isKnownPushTargetHost).
const REMOTE_HOST_LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?'
const REMOTE_HOST = `${REMOTE_HOST_LABEL}(?:\\.${REMOTE_HOST_LABEL})*`
const OWNER_REPO_PATH = '[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+\\.git'
const GITHUB_CLONE_URL = new RegExp(
  `^https:\\/\\/${REMOTE_HOST}(?::[0-9]{1,5})?\\/${OWNER_REPO_PATH}$`
)
const GITHUB_SSH_URL = new RegExp(`^git@${REMOTE_HOST}:${OWNER_REPO_PATH}$`)

function assertString(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') {
    throw new Error(`Invalid PR push target ${name}.`)
  }
}

export function isSafeGitRemoteName(remoteName: string): boolean {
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
    if (!isSafePushTargetRemoteUrl(candidate.remoteUrl)) {
      throw new Error('Invalid PR push target remote URL.')
    }
  }
  if (candidate.localBranchName !== undefined) {
    assertString(candidate.localBranchName, 'local branch name')
  }
}
