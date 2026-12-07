import { gitRefTargetsBranchOnRemote, splitRemoteBranchName } from './git-remote-branch-name'
import { findGitRemoteNameByFetchUrl } from './git-remote-url-index'

type GitCommandRunner = (args: string[]) => Promise<{ stdout: string }>

type RemoteTrackingRefExists = (remoteName: string, branchName: string) => Promise<boolean>

export type ConfiguredBranchRemoteUpstream = {
  upstreamName: string
  remoteName: string
  branchName: string
  isConfiguredUpstream: false
}

const FALLBACK_DEFAULT_BRANCH_NAMES = new Set(['main', 'master'])

type ConfiguredPushRemote = {
  remote: string
  branchRemote: string | null
}

export async function getGitConfigValue(
  runGit: GitCommandRunner,
  key: string
): Promise<string | null> {
  try {
    const { stdout } = await runGit(['config', '--get', key])
    const value = stdout.trim()
    return value || null
  } catch {
    return null
  }
}

function isUrlValuedRemote(remote: string): boolean {
  return /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(remote) || /^[^@/:]+@[^:]+:.+/.test(remote)
}

// Two URL-valued remotes formerly cost up to 2 × (1 + remotes) subprocesses.
async function findRemoteNameForUrl(
  runGit: GitCommandRunner,
  remoteUrl: string
): Promise<string | null> {
  try {
    const { stdout } = await runGit(['remote', '-v'])
    return findGitRemoteNameByFetchUrl(stdout, (candidateUrl) => candidateUrl === remoteUrl)
  } catch {
    return null
  }
}

async function readRemoteDefaultBranch(
  runGit: GitCommandRunner,
  remoteName: string
): Promise<string | null> {
  const prefix = `refs/remotes/${remoteName}/`
  try {
    const { stdout } = await runGit(['symbolic-ref', '--quiet', `${prefix}HEAD`])
    const ref = stdout.trim()
    return ref.startsWith(prefix) ? ref.slice(prefix.length) : null
  } catch {
    return null
  }
}

async function isRemoteDefaultBranch(
  runGit: GitCommandRunner,
  remoteName: string,
  branchName: string
): Promise<boolean> {
  if (isUrlValuedRemote(remoteName)) {
    return false
  }
  if (FALLBACK_DEFAULT_BRANCH_NAMES.has(branchName)) {
    return true
  }
  const remoteHead = await readRemoteDefaultBranch(runGit, remoteName)
  if (remoteHead !== null) {
    return remoteHead === branchName
  }
  // Git <2.48 omits refs/remotes/<remote>/HEAD on added remotes; fall back to origin's HEAD.
  return (await readRemoteDefaultBranch(runGit, 'origin')) === branchName
}

function stripRemoteRefPrefix(ref: string): string {
  if (ref.startsWith('refs/remotes/')) {
    return ref.slice('refs/remotes/'.length)
  }
  if (ref.startsWith('remotes/')) {
    return ref.slice('remotes/'.length)
  }
  return ref
}

function hasBaseRefOnDifferentRemote(baseRef: string | null, remoteName: string): boolean {
  const trimmed = baseRef?.trim()
  if (!trimmed || (trimmed.startsWith('refs/') && !trimmed.startsWith('refs/remotes/'))) {
    return false
  }
  const stripped = stripRemoteRefPrefix(trimmed)
  if (stripped.startsWith(`${remoteName}/`)) {
    return false
  }
  return splitRemoteBranchName(stripped) !== null
}

async function normalizeRemoteName(runGit: GitCommandRunner, remote: string): Promise<string> {
  if (!isUrlValuedRemote(remote)) {
    return remote
  }
  return (await findRemoteNameForUrl(runGit, remote)) ?? remote
}

export async function resolveConfiguredPushRemote(
  runGit: GitCommandRunner,
  branch: string
): Promise<ConfiguredPushRemote | null> {
  const [pushRemote, pushDefault, branchRemote] = await Promise.all([
    getGitConfigValue(runGit, `branch.${branch}.pushRemote`),
    getGitConfigValue(runGit, 'remote.pushDefault'),
    getGitConfigValue(runGit, `branch.${branch}.remote`)
  ])
  const remote = pushRemote ?? pushDefault ?? branchRemote
  if (!remote) {
    return null
  }
  const normalizedRemote = await normalizeRemoteName(runGit, remote)
  if (!branchRemote) {
    return { remote: normalizedRemote, branchRemote: null }
  }
  // Reuse the resolved remote when both config values match to avoid a duplicate `git remote -v`.
  const normalizedBranchRemote =
    branchRemote === remote ? normalizedRemote : await normalizeRemoteName(runGit, branchRemote)
  return { remote: normalizedRemote, branchRemote: normalizedBranchRemote }
}

export async function canPushConfiguredMergeBranchTarget(
  runGit: GitCommandRunner,
  args: {
    branch: string
    pushRemote: ConfiguredPushRemote
    branchRef: string
    baseRef: string | null
  }
): Promise<boolean> {
  const { branch, pushRemote, branchRef, baseRef } = args
  if (gitRefTargetsBranchOnRemote(baseRef, pushRemote.remote, branchRef)) {
    return false
  }
  if (branchRef === branch) {
    return true
  }
  // branch.merge belongs to branch.remote; origin and upstream are base remotes, not contributor forks.
  if (
    pushRemote.remote === 'origin' ||
    pushRemote.remote === 'upstream' ||
    pushRemote.branchRemote !== pushRemote.remote
  ) {
    return false
  }
  // Guard default branches on other remotes unless a recorded base on a different remote marks a fork PR.
  if (
    !hasBaseRefOnDifferentRemote(baseRef, pushRemote.remote) &&
    (await isRemoteDefaultBranch(runGit, pushRemote.remote, branchRef))
  ) {
    return false
  }
  return true
}

export async function getConfiguredBranchRemoteUpstream(
  runGit: GitCommandRunner,
  currentBranchName: string,
  remoteTrackingRefExists: RemoteTrackingRefExists
): Promise<ConfiguredBranchRemoteUpstream | null> {
  const [remote, mergeRef, baseRef] = await Promise.all([
    getGitConfigValue(runGit, `branch.${currentBranchName}.remote`),
    getGitConfigValue(runGit, `branch.${currentBranchName}.merge`),
    getGitConfigValue(runGit, `branch.${currentBranchName}.base`)
  ])
  const branchName = mergeRef?.replace(/^refs\/heads\//, '') ?? ''
  if (!remote || !branchName || branchName === mergeRef || remote === '.') {
    return null
  }

  const remoteName = isUrlValuedRemote(remote) ? await findRemoteNameForUrl(runGit, remote) : remote
  if (
    !remoteName ||
    gitRefTargetsBranchOnRemote(baseRef, remoteName, branchName) ||
    !(await remoteTrackingRefExists(remoteName, branchName))
  ) {
    return null
  }
  return {
    upstreamName: `${remoteName}/${branchName}`,
    remoteName,
    branchName,
    isConfiguredUpstream: false
  }
}

export async function hasConfiguredBranchPushTarget(
  runGit: GitCommandRunner,
  currentBranchName: string
): Promise<boolean> {
  const [pushRemote, mergeRef, baseRef] = await Promise.all([
    resolveConfiguredPushRemote(runGit, currentBranchName),
    getGitConfigValue(runGit, `branch.${currentBranchName}.merge`),
    getGitConfigValue(runGit, `branch.${currentBranchName}.base`)
  ])
  const remote = pushRemote?.remote
  const branchName = mergeRef?.replace(/^refs\/heads\//, '') ?? ''
  if (!pushRemote || !remote || remote === '.' || !branchName || branchName === mergeRef) {
    return false
  }
  return canPushConfiguredMergeBranchTarget(runGit, {
    branch: currentBranchName,
    pushRemote,
    branchRef: branchName,
    baseRef
  })
}
