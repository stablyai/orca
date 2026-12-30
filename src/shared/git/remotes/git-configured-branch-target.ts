import { gitRefTargetsBranchOnRemote, splitRemoteBranchName } from './git-remote-branch-name'
import { findGitRemoteNameByFetchUrl } from './git-remote-url-index'
import { errorMessage } from '../../errors/error-message'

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
  isExplicitPushRemote: boolean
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

async function readRemoteUrls(
  runGit: GitCommandRunner,
  remoteName: string,
  push: boolean
): Promise<string[] | null> {
  try {
    const args = ['remote', 'get-url', ...(push ? ['--push'] : []), '--all', '--', remoteName]
    const urls = (await runGit(args)).stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    return urls.length > 0 ? urls : null
  } catch {
    return null
  }
}

export async function readLiveRemoteDefaultBranch(
  runGit: GitCommandRunner,
  repository: string
): Promise<string | null> {
  try {
    const { stdout } = await runGit(['ls-remote', '--symref', '--', repository, 'HEAD'])
    for (const line of stdout.split(/\r?\n/)) {
      const match = /^ref:\s+refs\/heads\/(.+?)\s+HEAD$/.exec(line.trim())
      if (match?.[1]) {
        return match[1]
      }
    }
    return null
  } catch {
    return null
  }
}

async function matchesLiveRemoteDefaultBranch(
  runGit: GitCommandRunner,
  remoteName: string,
  branchName: string,
  endpoint: 'push' | 'fetch'
): Promise<boolean | null> {
  if (endpoint === 'fetch') {
    const liveHead = await readLiveRemoteDefaultBranch(runGit, remoteName)
    return liveHead === null ? null : liveHead === branchName
  }
  const [pushUrls, fetchUrls] = await Promise.all([
    readRemoteUrls(runGit, remoteName, true),
    readRemoteUrls(runGit, remoteName, false)
  ])
  if (!pushUrls) {
    return null
  }
  // Query the remote name when fetch and push share one URL so remote.<name>.* settings apply.
  const targets =
    pushUrls.length === 1 && fetchUrls?.length === 1 && pushUrls[0] === fetchUrls[0]
      ? [remoteName]
      : pushUrls
  const liveHeads = await Promise.all(
    targets.map((target) => readLiveRemoteDefaultBranch(runGit, target))
  )
  if (liveHeads.some((head) => head === branchName)) {
    return true
  }
  return liveHeads.some((head) => head === null) ? null : false
}

export async function isRemoteDefaultBranch(
  runGit: GitCommandRunner,
  remoteName: string,
  branchName: string,
  options?: { verifyRemoteHead?: boolean | 'push' | 'fetch' }
): Promise<boolean> {
  if (isUrlValuedRemote(remoteName)) {
    return false
  }
  if (FALLBACK_DEFAULT_BRANCH_NAMES.has(branchName)) {
    return true
  }
  const remoteHead = await readRemoteDefaultBranch(runGit, remoteName)
  // Git <2.48 omits refs/remotes/<remote>/HEAD on added remotes; fall back to origin's HEAD.
  const localMatches =
    remoteHead !== null
      ? remoteHead === branchName
      : remoteName !== 'origin' && (await readRemoteDefaultBranch(runGit, 'origin')) === branchName
  if (options?.verifyRemoteHead) {
    const liveMatch = await matchesLiveRemoteDefaultBranch(
      runGit,
      remoteName,
      branchName,
      options.verifyRemoteHead === 'fetch' ? 'fetch' : 'push'
    )
    if (liveMatch !== null) {
      return liveMatch
    }
  }
  return localMatches
}

export async function hasConfiguredRemote(
  runGit: GitCommandRunner,
  remoteName: string
): Promise<boolean> {
  const [url, pushUrl] = await Promise.all([
    getGitConfigValue(runGit, `remote.${remoteName}.url`),
    getGitConfigValue(runGit, `remote.${remoteName}.pushurl`)
  ])
  return url !== null || pushUrl !== null
}

export class GitTrackingRefReadError extends Error {
  constructor(refName: string, cause: unknown) {
    const detail = errorMessage(cause)
    super(`Failed to verify remote tracking ref '${refName}': ${detail}`)
    this.name = 'GitTrackingRefReadError'
  }
}

export async function remoteTrackingRefExists(
  runGit: GitCommandRunner,
  remoteName: string,
  branchName: string
): Promise<boolean> {
  const fullRef = `refs/remotes/${remoteName}/${branchName}`
  try {
    // for-each-ref exits 0 for missing refs so read failures surface instead of looking absent.
    const { stdout } = await runGit([
      'for-each-ref',
      '--count=1',
      '--format=%(refname)',
      '--',
      fullRef
    ])
    return stdout.trim() === fullRef
  } catch (error) {
    throw new GitTrackingRefReadError(fullRef, error)
  }
}

function hasBaseRefOnDifferentRemote(baseRef: string | null, remoteName: string): boolean {
  const trimmed = baseRef?.trim()
  if (!trimmed || (trimmed.startsWith('refs/') && !trimmed.startsWith('refs/remotes/'))) {
    return false
  }
  const stripped = trimmed.replace(/^(?:refs\/)?remotes\//, '')
  return !stripped.startsWith(`${remoteName}/`) && splitRemoteBranchName(stripped) !== null
}

async function normalizeRemoteName(runGit: GitCommandRunner, remote: string): Promise<string> {
  return isUrlValuedRemote(remote)
    ? ((await findRemoteNameForUrl(runGit, remote)) ?? remote)
    : remote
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
  const explicitPushRemote = pushRemote ?? pushDefault
  const remote = explicitPushRemote ?? branchRemote
  if (!remote) {
    return null
  }
  const isExplicitPushRemote = explicitPushRemote !== null
  const normalizedRemote = await normalizeRemoteName(runGit, remote)
  if (!branchRemote) {
    return { remote: normalizedRemote, branchRemote: null, isExplicitPushRemote }
  }
  // Reuse the resolved remote when both config values match to avoid a duplicate `git remote -v`.
  const normalizedBranchRemote =
    branchRemote === remote ? normalizedRemote : await normalizeRemoteName(runGit, branchRemote)
  return { remote: normalizedRemote, branchRemote: normalizedBranchRemote, isExplicitPushRemote }
}

/** Whether plain `git push` updates the branch this one tracks, whatever its name. */
async function gitPushesToTrackedBranch(runGit: GitCommandRunner): Promise<boolean> {
  const pushDefault = await getGitConfigValue(runGit, 'push.default')
  // `tracking` is Git's old name for `upstream`.
  return pushDefault === 'upstream' || pushDefault === 'tracking'
}

export async function canPushConfiguredMergeBranchTarget(
  runGit: GitCommandRunner,
  args: {
    branch: string
    pushRemote: ConfiguredPushRemote
    branchRef: string
    baseRef: string | null
    verifyRemoteHead?: boolean
  }
): Promise<boolean> {
  const { branch, pushRemote, branchRef, baseRef, verifyRemoteHead } = args
  if (gitRefTargetsBranchOnRemote(baseRef, pushRemote.remote, branchRef)) {
    return false
  }
  if (branchRef === branch) {
    return true
  }
  // branch.merge belongs to branch.remote.
  if (pushRemote.branchRemote !== pushRemote.remote) {
    return false
  }
  // origin and upstream are base remotes, not contributor forks: there the user's Git has to say so.
  const isBaseRemote = pushRemote.remote === 'origin' || pushRemote.remote === 'upstream'
  if (isBaseRemote && !(await gitPushesToTrackedBranch(runGit))) {
    return false
  }
  // Guard default branches unless a recorded base on a different remote marks a fork PR.
  return !(
    (isBaseRemote || !hasBaseRefOnDifferentRemote(baseRef, pushRemote.remote)) &&
    (await isRemoteDefaultBranch(runGit, pushRemote.remote, branchRef, { verifyRemoteHead }))
  )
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
    // A branch opened from its own remote branch has that branch as both base and upstream.
    (branchName !== currentBranchName &&
      gitRefTargetsBranchOnRemote(baseRef, remoteName, branchName)) ||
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

/** Null when Push has no configured target; the name is set only when Push returns to the tracked remote. */
export async function resolveConfiguredBranchPushTarget(
  runGit: GitCommandRunner,
  currentBranchName: string
): Promise<{ upstreamName: string | null } | null> {
  const [pushRemote, mergeRef, baseRef] = await Promise.all([
    resolveConfiguredPushRemote(runGit, currentBranchName),
    getGitConfigValue(runGit, `branch.${currentBranchName}.merge`),
    getGitConfigValue(runGit, `branch.${currentBranchName}.base`)
  ])
  const remote = pushRemote?.remote
  const branchName = mergeRef?.replace(/^refs\/heads\//, '') ?? ''
  if (!pushRemote || !remote || remote === '.' || !branchName || branchName === mergeRef) {
    return null
  }
  const target = { branch: currentBranchName, pushRemote, branchRef: branchName, baseRef }
  if (!(await canPushConfiguredMergeBranchTarget(runGit, target))) {
    return null
  }
  // A push to another remote must not name the tracked branch, or a linked review would match it.
  const pushesToTrackedRemote = remote === pushRemote.branchRemote && !isUrlValuedRemote(remote)
  return { upstreamName: pushesToTrackedRemote ? `${remote}/${branchName}` : null }
}
