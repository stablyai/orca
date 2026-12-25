import {
  getProcessOutputFields,
  iterateProcessOutputLines
} from '../../process-observation/process-output-field-scanner'
import { fetchDespiteSubmoduleFailure } from '../fetch/git-fetch-submodule-failure'
import { normalizeGitHubRemoteHost } from './git-remote-host-alias'
import { parseGitRemoteFetchUrls } from './git-remote-url-index'
import {
  normalizeGitRemoteUrl,
  splitGitRemoteKey,
  type GitRemoteKeyParts
} from './git-remote-identity'
import { getPublicForgeProviderForHost } from './public-forge-host'
import { isPlainRecord } from '../../validation/plain-record'

export type ForkSyncMode = 'ask' | 'safe-auto' | 'off'

export type GitForkSyncBlockedReason =
  | 'missing-origin'
  | 'missing-upstream'
  | 'upstream-mismatch'
  | 'missing-upstream-default-branch'
  | 'missing-origin-branch'
  | 'diverged'

export type GitForkSyncResult = {
  status: 'up-to-date' | 'synced' | 'blocked'
  reason?: GitForkSyncBlockedReason
  originRemote: string
  upstreamRemote: string
  branchName?: string
  ahead: number
  behind: number
}

export type GitForkSyncExpectedUpstream = {
  owner: string
  repo: string
  /** Absent means github.com. An upstream with this owner/repo on origin's server also matches. */
  host?: string
}

export type GitForkSyncRunner = (args: string[]) => Promise<{ stdout: string; stderr?: string }>

type ForkSyncMatchOptions = {
  resolveForkParent?: (originPath: string) => Promise<GitForkSyncExpectedUpstream | null>
  /** Expands the SSH config alias a remote URL connects through; null when it names no alias. */
  resolveSshHost?: (remoteUrl: string) => Promise<string | null>
}

type ForkRemote = GitRemoteKeyParts & { url: string }

const DEFAULT_ORIGIN_REMOTE = 'origin'
const DEFAULT_UPSTREAM_REMOTE = 'upstream'
const DEFAULT_BRANCH_FALLBACKS = ['main', 'master']
function parseRemoteHeadBranch(stdout: string): string | null {
  for (const line of iterateProcessOutputLines(stdout)) {
    const match = /^ref:\s+refs\/heads\/(.+?)\s+HEAD$/.exec(line.trim())
    if (match?.[1]) {
      return match[1]
    }
  }
  return null
}

function parseAheadBehind(stdout: string): { ahead: number; behind: number } {
  const [aheadRaw, behindRaw] = getProcessOutputFields(stdout, 2)
  return {
    ahead: Number.parseInt(aheadRaw ?? '0', 10) || 0,
    behind: Number.parseInt(behindRaw ?? '0', 10) || 0
  }
}

export function validateGitForkSyncExpectedUpstream(
  value: unknown,
  options: { required: true }
): GitForkSyncExpectedUpstream
export function validateGitForkSyncExpectedUpstream(
  value: unknown,
  options?: { required?: false }
): GitForkSyncExpectedUpstream | null
export function validateGitForkSyncExpectedUpstream(
  value: unknown,
  options: { required?: boolean } = {}
): GitForkSyncExpectedUpstream | null {
  if (value === undefined || value === null) {
    if (options.required) {
      throw new Error('Expected upstream is required.')
    }
    return null
  }
  if (!isPlainRecord(value)) {
    throw new Error('Invalid expected upstream.')
  }
  const owner = typeof value.owner === 'string' ? value.owner.trim() : ''
  const repo = typeof value.repo === 'string' ? value.repo.trim() : ''
  const host = typeof value.host === 'string' ? value.host.trim() : ''
  if (!owner || !repo) {
    throw new Error('Invalid expected upstream.')
  }
  return host ? { owner, repo, host } : { owner, repo }
}

function forkRemoteKey(key: string | null): GitRemoteKeyParts | null {
  // The shared normalizer keeps an uppercase `.GIT`, which git hosts accept like `.git`.
  return splitGitRemoteKey(key?.replace(/\.git$/i, ''), normalizeGitHubRemoteHost)
}

function expectedForkRemoteKey({
  owner,
  repo,
  host
}: GitForkSyncExpectedUpstream): GitRemoteKeyParts | null {
  return forkRemoteKey(`${host?.trim() || 'github.com'}/${owner.trim()}/${repo.trim()}`)
}

function parseForkRemote(url: string | undefined): ForkRemote | null {
  if (!url) {
    return null
  }
  const key = forkRemoteKey(normalizeGitRemoteUrl(url))
  return key ? { ...key, url } : null
}

async function fetchRemoteBranch(
  runGit: GitForkSyncRunner,
  remote: string,
  branchName: string
): Promise<boolean> {
  try {
    await fetchDespiteSubmoduleFailure(
      [
        'fetch',
        '--no-tags',
        '--prune',
        '--end-of-options',
        remote,
        `+refs/heads/${branchName}:refs/remotes/${remote}/${branchName}`
      ],
      runGit
    )
    return true
  } catch {
    return false
  }
}

async function resolveCommit(runGit: GitForkSyncRunner, ref: string): Promise<string | null> {
  try {
    return (await runGit(['rev-parse', '--verify', `${ref}^{commit}`])).stdout.trim() || null
  } catch {
    return null
  }
}

async function resolveRemoteDefaultBranch(
  runGit: GitForkSyncRunner,
  remote: string
): Promise<string | null> {
  try {
    const { stdout } = await runGit(['ls-remote', '--symref', '--end-of-options', remote, 'HEAD'])
    const branchName = parseRemoteHeadBranch(stdout)
    if (branchName) {
      return branchName
    }
  } catch {
    // Offline/stale metadata may still leave common default refs usable for conservative fast-forward checks.
  }

  for (const branchName of DEFAULT_BRANCH_FALLBACKS) {
    try {
      await runGit(['rev-parse', '--verify', `refs/remotes/${remote}/${branchName}^{commit}`])
      return branchName
    } catch {
      // Try the next common default branch.
    }
  }
  return null
}

/**
 * The saved host is advisory when origin and upstream share a server: a stale or missing host
 * falls back to origin's host, so a repo that moved servers still matches by owner/repo.
 */
async function isExpectedForkUpstream(
  remoteUrls: ReadonlyMap<string, string>,
  remotes: { originRemote: string; upstreamRemote: string },
  saved: GitForkSyncExpectedUpstream,
  { resolveForkParent, resolveSshHost }: ForkSyncMatchOptions
): Promise<boolean> {
  const expected = expectedForkRemoteKey(saved)
  const upstream = parseForkRemote(remoteUrls.get(remotes.upstreamRemote))
  if (!expected || !upstream) {
    return false
  }
  // Saved hosts are resolved, so an SSH config alias is compared by the HostName it expands to.
  const effectiveHost = async (remote: ForkRemote): Promise<string> => {
    const resolved = await resolveSshHost?.(remote.url)
    return resolved ? normalizeGitHubRemoteHost(resolved) : remote.host
  }
  let upstreamHost: Promise<string> | undefined
  const upstreamMatches = async (target: GitRemoteKeyParts): Promise<boolean> => {
    if (upstream.tail !== target.tail) {
      return false
    }
    if (upstream.host === target.host) {
      return true
    }
    upstreamHost ??= effectiveHost(upstream)
    return (await upstreamHost) === target.host
  }
  if (await upstreamMatches(expected)) {
    return true
  }
  const origin = parseForkRemote(remoteUrls.get(remotes.originRemote))
  if (!origin) {
    return false
  }
  // Hostless saves predate Enterprise host tracking, and a saved host goes stale when a repo
  // migrates servers; a fork's parent lives on origin's server either way.
  if (upstream.tail === expected.tail) {
    const originHost = await effectiveHost(origin)
    const forge = getPublicForgeProviderForHost(originHost)
    if (
      (!forge || forge === 'github') &&
      (await upstreamMatches({ ...expected, host: originHost }))
    ) {
      return true
    }
  }
  // A fork linked as its own project saves itself as repo.upstream; verify the real GitHub parent.
  if (!resolveForkParent || origin.tail !== expected.tail) {
    return false
  }
  const parentUpstream = await resolveForkParent(expected.tail)
  const parent = parentUpstream && expectedForkRemoteKey(parentUpstream)
  return !!parent && (await upstreamMatches(parent))
}

export async function syncForkDefaultBranch(
  runGit: GitForkSyncRunner,
  options: {
    originRemote?: string
    upstreamRemote?: string
    expectedUpstream?: GitForkSyncExpectedUpstream | null
  } & ForkSyncMatchOptions = {}
): Promise<GitForkSyncResult> {
  const originRemote = options.originRemote ?? DEFAULT_ORIGIN_REMOTE
  const upstreamRemote = options.upstreamRemote ?? DEFAULT_UPSTREAM_REMOTE
  const expectedUpstream = validateGitForkSyncExpectedUpstream(options.expectedUpstream)
  const baseResult = { originRemote, upstreamRemote, ahead: 0, behind: 0 }
  const { stdout: remoteStdout } = await runGit(['remote', '-v'])
  const remoteUrls = parseGitRemoteFetchUrls(remoteStdout)
  const remotes = new Set<string>(remoteUrls.keys())
  for (const line of iterateProcessOutputLines(remoteStdout)) {
    const tabIndex = line.indexOf('\t')
    const name = (tabIndex > 0 ? line.slice(0, tabIndex) : line).trim()
    if (name) {
      remotes.add(name)
    }
  }
  if (!remotes.has(originRemote)) {
    return { ...baseResult, status: 'blocked', reason: 'missing-origin' }
  }
  if (!remotes.has(upstreamRemote)) {
    return { ...baseResult, status: 'blocked', reason: 'missing-upstream' }
  }
  if (
    expectedUpstream &&
    !(await isExpectedForkUpstream(
      remoteUrls,
      { originRemote, upstreamRemote },
      expectedUpstream,
      options
    ))
  ) {
    return { ...baseResult, status: 'blocked', reason: 'upstream-mismatch' }
  }

  const branchName = await resolveRemoteDefaultBranch(runGit, upstreamRemote)
  if (!branchName) {
    return { ...baseResult, status: 'blocked', reason: 'missing-upstream-default-branch' }
  }
  await runGit(['check-ref-format', `refs/heads/${branchName}`])

  const originRef = `refs/remotes/${originRemote}/${branchName}`
  const upstreamRef = `refs/remotes/${upstreamRemote}/${branchName}`
  const resultWithBranch = { ...baseResult, branchName }

  if (!(await fetchRemoteBranch(runGit, upstreamRemote, branchName))) {
    return { ...resultWithBranch, status: 'blocked', reason: 'missing-upstream-default-branch' }
  }
  if (!(await fetchRemoteBranch(runGit, originRemote, branchName))) {
    return { ...resultWithBranch, status: 'blocked', reason: 'missing-origin-branch' }
  }

  const upstreamOid = await resolveCommit(runGit, upstreamRef)
  if (!upstreamOid) {
    return { ...resultWithBranch, status: 'blocked', reason: 'missing-upstream-default-branch' }
  }
  const originOid = await resolveCommit(runGit, originRef)
  if (!originOid) {
    return { ...resultWithBranch, status: 'blocked', reason: 'missing-origin-branch' }
  }

  const counts =
    originOid === upstreamOid && /^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(originOid)
      ? { ahead: 0, behind: 0 }
      : parseAheadBehind(
          (await runGit(['rev-list', '--left-right', '--count', `${originOid}...${upstreamOid}`]))
            .stdout
        )

  // For valid commits, rev-list --left-right --count reports ahead === 0 iff originOid is an ancestor of upstreamOid.
  if (counts.ahead > 0) {
    return { ...resultWithBranch, ...counts, status: 'blocked', reason: 'diverged' }
  }
  if (counts.behind === 0) {
    return { ...resultWithBranch, ...counts, status: 'up-to-date' }
  }

  await runGit([
    'push',
    '--end-of-options',
    originRemote,
    `${upstreamOid}:refs/heads/${branchName}`
  ])
  await fetchRemoteBranch(runGit, originRemote, branchName)
  return { ...resultWithBranch, ...counts, status: 'synced' }
}
