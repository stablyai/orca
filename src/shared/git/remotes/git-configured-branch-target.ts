import { gitRefTargetsBranchOnRemote } from './git-remote-branch-name'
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

export type ConfiguredPushRemote = {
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
  const remoteHead = await readRemoteDefaultBranch(runGit, remoteName)
  if (remoteHead !== null) {
    return remoteHead === branchName
  }
  // Git <2.48 does not write refs/remotes/<remote>/HEAD on fetch; guard standard default names without borrowing origin's HEAD.
  return FALLBACK_DEFAULT_BRANCH_NAMES.has(branchName)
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
  const normalizedRemote = isUrlValuedRemote(remote)
    ? ((await findRemoteNameForUrl(runGit, remote)) ?? remote)
    : remote
  // The two usually name the same URL; resolving it twice reads the remote table twice.
  if (!branchRemote) {
    return { remote: normalizedRemote, branchRemote: null }
  }
  return {
    remote: normalizedRemote,
    branchRemote:
      branchRemote === remote
        ? normalizedRemote
        : isUrlValuedRemote(branchRemote)
          ? ((await findRemoteNameForUrl(runGit, branchRemote)) ?? branchRemote)
          : branchRemote
  }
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
  // Without a recorded base (e.g. a branch cut in a terminal), do not push into another remote's default branch.
  if (!baseRef && (await isRemoteDefaultBranch(runGit, pushRemote.remote, branchRef))) {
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
