import {
  readGitConfigSnapshot,
  type GitConfigSnapshot
} from '../commands/git-config-snapshot-runner'
import { gitRefTargetsBranchOnRemote } from './git-remote-branch-name'
import { parseGitRemoteVerboseLine } from './git-remote-url-index'

export type GitReviewBranchSource = {
  remoteName: string
  urls: string[]
  branchName: string
  /** A constrained publish destination; null leaves discovery usable without claiming a push head. */
  pushBranchName?: string | null
  trackedBranchName?: string
  trackedUrls?: string[]
  /** The PR number a checkout recorded, in the repository the branch fetches from. May be stale. */
  trackedPullRequest?: { number: number; remoteName: string; urls: string[] }
}

type GitExec = (args: string[]) => Promise<{ stdout: string }>

function mappedPushBranch(spec: string, branch: string): string | null {
  const clean = spec.replace(/^\+/, '')
  if (clean === ':') {
    return branch
  }
  const [source, explicitDestination] = clean.split(':')
  const destination = explicitDestination ?? (source === 'HEAD' ? branch : source)
  if (!source) {
    return null
  }
  const normalized =
    source === 'HEAD'
      ? `refs/heads/${branch}`
      : source.startsWith('refs/')
        ? source
        : `refs/heads/${source}`
  const fullBranch = `refs/heads/${branch}`
  const star = normalized.indexOf('*')
  let target = destination
  if (star !== -1) {
    const prefix = normalized.slice(0, star)
    const suffix = normalized.slice(star + 1)
    if (!fullBranch.startsWith(prefix) || !fullBranch.endsWith(suffix)) {
      return null
    }
    target = destination.replace('*', () =>
      fullBranch.slice(prefix.length, fullBranch.length - suffix.length)
    )
  } else if (normalized !== fullBranch) {
    return null
  }
  if (
    !target ||
    target === 'HEAD' ||
    (target.startsWith('refs/') && !target.startsWith('refs/heads/'))
  ) {
    throw new Error('Review push destination is not a branch')
  }
  return target.replace(/^refs\/heads\//, '')
}

/** What Git config says about pushing one branch. */
type BranchPushConfig = {
  branch: string
  remote: string
  /** The branch tracks a local branch and names no push remote, so `remote` is only a guess. */
  tracksLocalBranch: boolean
  trackedRemote: string | undefined
  /** The full ref it tracks; `trackedBranch` is its name when it is a branch. */
  trackedRef: string | undefined
  trackedBranch: string | undefined
  hasUpstream: boolean
  pushesToTrackedRemote: boolean
  /** Git refuses to push to an upstream that names several branches. */
  hasSeveralUpstreams: boolean
  /** Named for this branch or for the whole repository. */
  hasPushRemote: boolean
  /** Compared as written: a remote's name and its URL count as different here. */
  pushRemoteIsTracked: boolean
  /** `remote.<name>.push`: these rules win over `push.default`. */
  specs: string[]
  pushDefault: string
  autoSetupRemote: boolean
}

function lastConfigValue(config: GitConfigSnapshot, key: string): string | undefined {
  return config.get(key)?.at(-1)?.trim() || undefined
}

function readBranchPushConfig(
  config: GitConfigSnapshot,
  branch: string,
  normalizeRemote: (remote: string) => string
): BranchPushConfig {
  const trackedRemoteValue = lastConfigValue(config, `branch.${branch}.remote`)
  const trackedRemote = trackedRemoteValue ? normalizeRemote(trackedRemoteValue) : undefined
  const pushRemoteValue =
    lastConfigValue(config, `branch.${branch}.pushremote`) ??
    lastConfigValue(config, 'remote.pushdefault')
  const configuredRemote = normalizeRemote(pushRemoteValue ?? trackedRemote ?? 'origin')
  const tracksLocalBranch = configuredRemote === '.' && !pushRemoteValue
  const remote = tracksLocalBranch ? 'origin' : configuredRemote
  if (remote === '.') {
    throw new Error('Review publish remote is local')
  }
  const trackedRef = lastConfigValue(config, `branch.${branch}.merge`)
  return {
    branch,
    remote,
    tracksLocalBranch,
    trackedRemote,
    trackedRef,
    trackedBranch: trackedRef?.startsWith('refs/heads/')
      ? trackedRef.slice('refs/heads/'.length)
      : undefined,
    hasUpstream: Boolean(trackedRemote && trackedRef),
    pushesToTrackedRemote: !tracksLocalBranch && remote === trackedRemote,
    hasSeveralUpstreams:
      Boolean(trackedRemote) && (config.get(`branch.${branch}.merge`)?.length ?? 0) > 1,
    hasPushRemote: pushRemoteValue !== undefined,
    pushRemoteIsTracked: !pushRemoteValue || pushRemoteValue === trackedRemoteValue,
    specs: config.get(`remote.${remote}.push`) ?? [],
    pushDefault: lastConfigValue(config, 'push.default') ?? 'simple',
    autoSetupRemote: /^(true|yes|on|1)$/i.test(
      lastConfigValue(config, 'push.autosetupremote') ?? ''
    )
  }
}

/** The name the remote's push rules give the branch, if one matches it. */
function mappedDestination({ specs, branch }: BranchPushConfig): string | undefined {
  const destinations = new Set(
    specs.map((spec) => mappedPushBranch(spec, branch)).filter((value) => value !== null)
  )
  if (destinations.size > 1) {
    throw new Error('Review push destination is ambiguous')
  }
  return destinations.values().next().value
}

/** The branch a plain `git push` updates when the remote has no push rules; null when it updates none. */
function defaultPushDestination(push: BranchPushConfig, defaultRemote: string): string | null {
  const { branch, trackedBranch } = push
  switch (push.pushDefault) {
    case 'nothing':
      return null
    case 'upstream':
      if (push.pushesToTrackedRemote) {
        if (!push.trackedRef) {
          throw new Error('Review upstream is unavailable')
        }
        return push.hasSeveralUpstreams ? null : (trackedBranch ?? null)
      }
      if (push.hasPushRemote) {
        throw new Error('Review upstream belongs to another remote')
      }
      if (!push.hasUpstream && !push.autoSetupRemote) {
        return null
      }
      return push.hasSeveralUpstreams ? null : branch
    // Git's old name for `upstream`. Only the number of upstreams is checked for it.
    case 'tracking':
      return push.hasSeveralUpstreams ? null : branch
    case 'simple': {
      const lacksUpstream =
        !push.hasUpstream && push.remote === (push.trackedRemote ?? defaultRemote)
      const upstreamHasOtherName =
        push.pushesToTrackedRemote && Boolean(trackedBranch) && trackedBranch !== branch
      const refuses =
        (lacksUpstream && !push.autoSetupRemote) ||
        upstreamHasOtherName ||
        (push.hasSeveralUpstreams && push.pushRemoteIsTracked)
      return refuses ? null : branch
    }
    default:
      return branch
  }
}

function pushDestination(
  push: BranchPushConfig,
  mapped: string | undefined,
  defaultRemote: string
): string | null {
  if (push.tracksLocalBranch) {
    return null
  }
  return push.specs.length > 0 ? (mapped ?? null) : defaultPushDestination(push, defaultRemote)
}

/** The tracked branch on the push remote, when it has another name and is not just the base. */
function otherTrackedBranch(
  config: GitConfigSnapshot,
  { branch, remote, pushesToTrackedRemote, trackedBranch }: BranchPushConfig
): string | undefined {
  if (!pushesToTrackedRemote || !trackedBranch || trackedBranch === branch) {
    return undefined
  }
  const base = lastConfigValue(config, `branch.${branch}.base`)
  return gitRefTargetsBranchOnRemote(base, remote, trackedBranch) ? undefined : trackedBranch
}

export type GitReviewBranchSourceResolver = {
  resolve: (branch: string) => GitReviewBranchSource | Error
  /** True when Git config names a merge target for the branch (`branch.<name>.merge`). */
  hasTrackingConfig: (branch: string) => boolean
  remoteNames: string[]
}

/** One repository snapshot resolves any queried branch lazily, avoiding per-branch allocation for the whole repo. */
export async function createGitReviewBranchSourceResolver(
  runGit: GitExec
): Promise<GitReviewBranchSourceResolver> {
  const config = await readGitConfigSnapshot(runGit)
  const { stdout } = await runGit(['remote', '-v'])
  const remotes = new Map<string, { fetch: string[]; push: string[] }>()
  for (const line of stdout.split(/\r?\n/)) {
    const entry = parseGitRemoteVerboseLine(line)
    if (!entry) {
      continue
    }
    const urls = remotes.get(entry.name) ?? { fetch: [], push: [] }
    urls[entry.direction].push(entry.url)
    remotes.set(entry.name, urls)
  }
  const remoteIdentities = new Map<string, string>()
  for (const [name, urls] of remotes) {
    for (const url of [...urls.fetch, ...(config.get(`remote.${name}.url`) ?? [])]) {
      if (!remoteIdentities.has(url)) {
        remoteIdentities.set(url, name)
      }
    }
  }
  const normalizeRemote = (remote: string): string =>
    remote === '.' ? remote : (remoteIdentities.get(remote) ?? remote)
  const expandedUrls = new Map<string, string[]>()
  const urlsFor = (remote: string): string[] => {
    const cached = expandedUrls.get(remote)
    if (cached) {
      return cached
    }
    const known = remotes.get(remote)
    const urls = known?.push.length ? known.push : known?.fetch
    const result =
      urls ??
      (/^[a-z][a-z0-9+.-]*:\/\//i.test(remote) || /^[^\s/:]+@[^:]+:.+/.test(remote)
        ? [rewritePushUrl(config, remote)]
        : [])
    if (result.length === 0) {
      throw new Error('Review source remote is unavailable')
    }
    expandedUrls.set(remote, result)
    return result
  }
  // Without a remote called origin, the lookup of its URLs fails.
  const [firstRemote] = remotes.keys()
  const defaultRemote = remotes.size === 1 ? firstRemote : 'origin'
  const readSource = (branch: string): GitReviewBranchSource => {
    const push = readBranchPushConfig(config, branch, normalizeRemote)
    const { remote, trackedRemote } = push
    const mapped = mappedDestination(push)
    const branchName = mapped ?? branch
    const pushBranchName = pushDestination(push, mapped, defaultRemote)
    const trackedBranchName = mapped === undefined ? otherTrackedBranch(config, push) : undefined
    const pullNumber = checkedOutPullNumber(config, branch)
    return {
      remoteName: remote,
      urls: urlsFor(remote),
      branchName,
      ...(pushBranchName !== branchName ? { pushBranchName } : {}),
      ...(trackedBranchName
        ? { trackedBranchName, trackedUrls: remotes.get(remote)?.fetch ?? [remote] }
        : {}),
      ...(pullNumber !== null && trackedRemote
        ? {
            trackedPullRequest: {
              number: pullNumber,
              remoteName: trackedRemote,
              urls: remotes.get(trackedRemote)?.fetch ?? [trackedRemote]
            }
          }
        : {})
    }
  }
  const resolved = new Map<string, GitReviewBranchSource | Error>()
  const resolve = (branch: string): GitReviewBranchSource | Error => {
    const cached = resolved.get(branch)
    if (cached) {
      return cached
    }
    let result: GitReviewBranchSource | Error
    try {
      result = readSource(branch)
    } catch {
      result = new Error('Cannot establish a unique hosted review source')
    }
    resolved.set(branch, result)
    return result
  }
  const hasTrackingConfig = (branch: string): boolean =>
    (config.get(`branch.${branch}.merge`)?.length ?? 0) > 0
  return { resolve, hasTrackingConfig, remoteNames: [...remotes.keys()] }
}

/** `gh pr checkout` tracks refs/pull/N/head when it cannot push to the fork's branch. */
function checkedOutPullNumber(config: GitConfigSnapshot, branch: string): number | null {
  const remote = config.get(`branch.${branch}.remote`)?.at(-1)
  // A branch started from the checkout can inherit remote and merge, but never pushRemote.
  if (!remote || config.get(`branch.${branch}.pushremote`)?.at(-1) !== remote) {
    return null
  }
  const merges = config.get(`branch.${branch}.merge`) ?? []
  const match = merges.length === 1 ? /^refs\/pull\/([1-9]\d*)\/head$/.exec(merges[0]) : null
  const number = Number(match?.[1])
  return Number.isSafeInteger(number) ? number : null
}

function rewritePushUrl(config: GitConfigSnapshot, url: string): string {
  for (const suffix of ['.pushinsteadof', '.insteadof']) {
    let match: { prefix: string; base: string } | undefined
    for (const [key, values] of config) {
      if (!key.startsWith('url.') || !key.endsWith(suffix)) {
        continue
      }
      for (const prefix of values) {
        if (url.startsWith(prefix) && (!match || prefix.length > match.prefix.length)) {
          match = { prefix, base: key.slice(4, -suffix.length) }
        }
      }
    }
    if (match) {
      return match.base + url.slice(match.prefix.length)
    }
  }
  return url
}
