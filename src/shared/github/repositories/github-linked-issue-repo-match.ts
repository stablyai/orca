import {
  isUnresolvedSshHostAlias,
  normalizeForgeWebHost
} from '../../git/remotes/git-remote-host-alias'
import {
  deriveOriginStandInRemoteName,
  isSameCloneRemote,
  matchGitRemoteKeyParts,
  normalizeGitRemoteUrl,
  splitGitRemoteKey
} from '../../git/remotes/git-remote-identity'
import { parseGitRemoteFetchUrls } from '../../git/remotes/git-remote-url-index'
import type { Repo } from '../../repository/repo-types'
import { isLinkedIssueNumber } from '../../source-control/ai/recipes/source-control-ai-action-variables'
import type { TaskSourceContext } from '../../work-items/task-source-context'
import {
  getWorktreeGitHubIssueRepository,
  getWorktreeGitHubIssueUrl
} from '../../worktree/github-issue-repository'
import type { WorkspaceAttachment, WorkspaceLinkedItem } from '../../worktree/types'
import { parseGitHubIssueOrPRLink } from './links'
import type { GitHubRepositoryIdentity } from './repository-identity'
import { githubRepoIdentityKey, repoUpstreamIdentityKey } from './repository-identity-key'

const EXPLICIT_PORT_RE = /:\d+$/

function parseHttpEndpointHostPort(url: string): string | null {
  const trimmed = url.trim()
  if (!/^https?:\/\//i.test(trimmed)) {
    return null
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    const hostname = parsed.hostname.toLowerCase()
    const normalizedHost = hostname === 'www.github.com' ? 'github.com' : hostname
    const effectivePort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80')
    return `${normalizedHost}:${effectivePort}`
  } catch {
    return null
  }
}

function parseHttpHost(url: string): string | null {
  const trimmed = url.trim()
  if (!/^https?:\/\//i.test(trimmed)) {
    return null
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    const host = parsed.host.toLowerCase()
    return host === 'www.github.com' ? 'github.com' : host
  } catch {
    return null
  }
}

function issueUrlProtocol(issueUrl: string | null | undefined): 'http:' | 'https:' {
  const trimmed = issueUrl?.trim()
  if (trimmed && /^http:\/\//i.test(trimmed)) {
    return 'http:'
  }
  return 'https:'
}

function hasExplicitPort(host: string | undefined): boolean {
  return Boolean(host && EXPLICIT_PORT_RE.test(host.trim()))
}

function doesGitRemoteUrlMatchGitHubSlug(args: {
  issueUrl?: string | null
  slug: GitHubRepositoryIdentity
  remoteUrl: string
  canonicalKey?: string | null
  webOrigin?: string | null
}): boolean | 'unknown' {
  const host = args.slug.host?.trim() || 'github.com'
  const issueRepoUrl = `${issueUrlProtocol(args.issueUrl)}//${host}/${args.slug.owner}/${args.slug.repo}`
  // Reject differing HTTP(S) host:port endpoints before any port-stripping canonical or split-key fallback.
  const issueEndpoint =
    (args.issueUrl ? parseHttpEndpointHostPort(args.issueUrl) : null) ??
    parseHttpEndpointHostPort(issueRepoUrl)
  const remoteEndpoint =
    parseHttpEndpointHostPort(args.remoteUrl) ??
    (args.webOrigin ? parseHttpEndpointHostPort(args.webOrigin) : null)
  if (issueEndpoint && remoteEndpoint && issueEndpoint !== remoteEndpoint) {
    return false
  }
  if (args.remoteUrl && isSameCloneRemote(issueRepoUrl, args.remoteUrl)) {
    return true
  }
  const canonicalKey = args.canonicalKey?.trim()
  if (!canonicalKey) {
    return remoteEndpoint ? false : 'unknown'
  }
  const issueHasPort = hasExplicitPort(args.slug.host)
  if (
    !issueHasPort &&
    normalizeGitRemoteUrl(issueRepoUrl)?.toLowerCase() === canonicalKey.toLowerCase()
  ) {
    return true
  }
  const issueParts = splitGitRemoteKey(
    `${host}/${args.slug.owner}/${args.slug.repo}`,
    normalizeForgeWebHost
  )
  const remoteParts = splitGitRemoteKey(canonicalKey, normalizeForgeWebHost)
  if (!issueParts || !remoteParts) {
    return 'unknown'
  }
  if (issueHasPort) {
    // Portless canonical keys can still disprove a different owner/repo, but cannot prove the same port.
    return remoteParts.tail !== issueParts.tail ? false : 'unknown'
  }
  return matchGitRemoteKeyParts(remoteParts, issueParts)
}

function deriveOriginHostInfo(args: {
  originUrl?: string | null
  repo?: Pick<Repo, 'gitRemoteIdentity'> | null
}): { host?: string; httpEndpoint: string | null } {
  const remote = args.repo?.gitRemoteIdentity
  const candidateRemoteUrl = args.originUrl ?? remote?.remoteUrl ?? null
  const webOriginMatchesOrigin =
    remote?.webOrigin &&
    (!args.originUrl ||
      remote.remoteUrl === args.originUrl ||
      normalizeGitRemoteUrl(args.originUrl) === remote.canonicalKey)
      ? remote.webOrigin
      : null
  const httpUrl =
    (candidateRemoteUrl && parseHttpEndpointHostPort(candidateRemoteUrl)
      ? candidateRemoteUrl
      : null) ??
    (webOriginMatchesOrigin && parseHttpEndpointHostPort(webOriginMatchesOrigin)
      ? webOriginMatchesOrigin
      : null)
  if (httpUrl) {
    return {
      host: parseHttpHost(httpUrl) ?? undefined,
      httpEndpoint: parseHttpEndpointHostPort(httpUrl)
    }
  }
  const canonical =
    (candidateRemoteUrl ? normalizeGitRemoteUrl(candidateRemoteUrl) : null) ??
    remote?.canonicalKey ??
    null
  const parts = splitGitRemoteKey(canonical, normalizeForgeWebHost)
  return {
    host: parts && !isUnresolvedSshHostAlias(parts.host) ? parts.host : undefined,
    httpEndpoint: null
  }
}

function doesConfirmedForkParentMatchGitHubSlug(args: {
  repo?: Pick<Repo, 'gitRemoteIdentity' | 'upstream'> | null
  slug: GitHubRepositoryIdentity
  issueUrl?: string | null
  originUrl?: string | null
}): boolean {
  const upstream = args.repo?.upstream
  if (!upstream?.owner || !upstream?.repo) {
    return false
  }
  const originInfo = deriveOriginHostInfo({ originUrl: args.originUrl, repo: args.repo })
  const explicitHost = upstream.host?.trim()
  const effectiveHost = explicitHost || originInfo.host
  if (!effectiveHost) {
    return false
  }
  // Preserve HTTP(S) scheme/port distinctions when upstream inherits origin's host without an explicit port.
  if (!explicitHost && originInfo.httpEndpoint) {
    const issueEndpoint =
      (args.issueUrl ? parseHttpEndpointHostPort(args.issueUrl) : null) ??
      parseHttpEndpointHostPort(
        `${issueUrlProtocol(args.issueUrl)}//${args.slug.host?.trim() || 'github.com'}/${args.slug.owner}/${args.slug.repo}`
      )
    if (issueEndpoint && issueEndpoint !== originInfo.httpEndpoint) {
      return false
    }
  }
  const itemKey = githubRepoIdentityKey(args.slug)
  const upstreamKey = githubRepoIdentityKey({
    ...upstream,
    host: effectiveHost
  })
  return itemKey === upstreamKey
}

function doesRepoMetadataMatchGitHubSlug(
  selectedRepo: Pick<Repo, 'gitRemoteIdentity' | 'upstream'>,
  slug: GitHubRepositoryIdentity,
  issueUrl?: string | null
): boolean | 'unknown' {
  const remote = selectedRepo.gitRemoteIdentity
  if (!remote) {
    return doesConfirmedForkParentMatchGitHubSlug({ repo: selectedRepo, slug, issueUrl })
      ? true
      : 'unknown'
  }
  const remoteMatch = doesGitRemoteUrlMatchGitHubSlug({
    issueUrl,
    slug,
    remoteUrl: remote.remoteUrl,
    canonicalKey: remote.canonicalKey,
    webOrigin: remote.webOrigin
  })
  if (
    remoteMatch === true ||
    doesConfirmedForkParentMatchGitHubSlug({ repo: selectedRepo, slug, issueUrl })
  ) {
    return true
  }
  return remoteMatch
}

export type GitHubTargetRemoteUrls = {
  originUrl: string | null
  upstreamUrl: string | null
}

/** Pick only target remotes (origin or its stand-in, plus upstream) so extra remotes never match as the repo. */
export function resolveGitHubTargetRemoteUrls(remoteVerboseStdout: string): GitHubTargetRemoteUrls {
  const fetchUrls = parseGitRemoteFetchUrls(remoteVerboseStdout)
  const rawOriginUrl = fetchUrls.get('origin') ?? null
  const hasNetworkOrigin = rawOriginUrl !== null && normalizeGitRemoteUrl(rawOriginUrl) !== null
  const standInName = hasNetworkOrigin ? null : deriveOriginStandInRemoteName(remoteVerboseStdout)
  const originUrl = hasNetworkOrigin
    ? rawOriginUrl
    : standInName
      ? (fetchUrls.get(standInName) ?? null)
      : null
  const rawUpstreamUrl = fetchUrls.get('upstream') ?? null
  const upstreamUrl =
    rawUpstreamUrl !== null && normalizeGitRemoteUrl(rawUpstreamUrl) !== null
      ? rawUpstreamUrl
      : null
  return { originUrl, upstreamUrl }
}

export function doesGitHubLinkedIssueMatchRepo(args: {
  linkedWorkItem: Pick<WorkspaceLinkedItem, 'url' | 'repoId'> | null | undefined
  taskSourceContext?: Pick<TaskSourceContext, 'provider' | 'repoId'> | null
  selectedRepo: Pick<Repo, 'id' | 'gitRemoteIdentity' | 'upstream'> | null | undefined
  selectedRepoSlug?: GitHubRepositoryIdentity | null
}): boolean {
  const { linkedWorkItem, taskSourceContext, selectedRepo, selectedRepoSlug } = args
  if (!selectedRepo) {
    return false
  }
  const itemLink = linkedWorkItem?.url ? parseGitHubIssueOrPRLink(linkedWorkItem.url) : null
  if (itemLink) {
    if (selectedRepoSlug) {
      const itemKey = githubRepoIdentityKey(itemLink.slug)
      const selectedKey = githubRepoIdentityKey(selectedRepoSlug)
      if (itemKey === selectedKey) {
        return true
      }
      const upstreamKey = repoUpstreamIdentityKey(selectedRepo, selectedKey)
      return upstreamKey !== null && itemKey === upstreamKey
    }
    const remoteMatch = doesRepoMetadataMatchGitHubSlug(
      selectedRepo,
      itemLink.slug,
      linkedWorkItem?.url
    )
    if (remoteMatch !== 'unknown') {
      return remoteMatch
    }
  }
  if (linkedWorkItem?.repoId) {
    return linkedWorkItem.repoId === selectedRepo.id
  }
  if (taskSourceContext?.provider === 'github' && taskSourceContext.repoId) {
    return taskSourceContext.repoId === selectedRepo.id
  }
  return false
}

type SameRepoLinkedIssueMeta = {
  linkedIssue?: number | null
  linkedWorkItem?: WorkspaceLinkedItem | null
  linkedItems?: WorkspaceAttachment[]
}

function findGitHubIssueAttachmentRepoId(
  meta: SameRepoLinkedIssueMeta,
  issueNumber: number
): string | null {
  const linked = meta.linkedWorkItem
  if (
    linked &&
    linked.provider === 'github' &&
    linked.type === 'issue' &&
    linked.number === issueNumber &&
    linked.repoId
  ) {
    return linked.repoId
  }
  for (const item of meta.linkedItems ?? []) {
    if (item.provider === 'github' && item.type === 'issue' && item.number === issueNumber) {
      if (item.repoId) {
        return item.repoId
      }
      if (item.taskSourceContext?.provider === 'github' && item.taskSourceContext.repoId) {
        return item.taskSourceContext.repoId
      }
    }
  }
  return null
}

/** Return the linked GitHub issue number only when it belongs to this repository; omit cross-repo numbers. */
export function resolveSameRepoGitHubLinkedIssueNumber(args: {
  meta: SameRepoLinkedIssueMeta | null | undefined
  repoId?: string | null
  repo?: Pick<Repo, 'id' | 'gitRemoteIdentity' | 'upstream'> | null
  targetRemotes?: GitHubTargetRemoteUrls
}): number | null {
  const { meta, repoId, repo, targetRemotes } = args
  if (!meta || !isLinkedIssueNumber(meta.linkedIssue)) {
    return null
  }
  const issueNumber = meta.linkedIssue
  const effectiveRepoId = repoId ?? repo?.id ?? null
  const attachmentRepoId = findGitHubIssueAttachmentRepoId(meta, issueNumber)
  const issueUrl = getWorktreeGitHubIssueUrl({
    linkedIssue: issueNumber,
    linkedWorkItem: meta.linkedWorkItem,
    linkedItems: meta.linkedItems
  })
  const linkedRepo = getWorktreeGitHubIssueRepository({
    linkedIssue: issueNumber,
    linkedWorkItem: meta.linkedWorkItem,
    linkedItems: meta.linkedItems
  })

  if (!linkedRepo) {
    if (attachmentRepoId && effectiveRepoId && attachmentRepoId !== effectiveRepoId) {
      return null
    }
    return issueNumber
  }

  const targetRemoteUrls = [targetRemotes?.originUrl, targetRemotes?.upstreamUrl].filter(
    (url): url is string => typeof url === 'string' && url.trim().length > 0
  )
  if (targetRemoteUrls.length > 0) {
    let anyUnknown = false
    for (const remoteUrl of targetRemoteUrls) {
      const verdict = doesGitRemoteUrlMatchGitHubSlug({
        issueUrl,
        slug: linkedRepo,
        remoteUrl,
        canonicalKey: normalizeGitRemoteUrl(remoteUrl)
      })
      if (verdict === true) {
        return issueNumber
      }
      if (verdict === 'unknown') {
        anyUnknown = true
      }
    }
    if (
      doesConfirmedForkParentMatchGitHubSlug({
        repo,
        slug: linkedRepo,
        issueUrl,
        originUrl: targetRemotes?.originUrl
      })
    ) {
      return issueNumber
    }
    if (!anyUnknown) {
      return null
    }
  }

  if (repo) {
    const repoMatch = doesRepoMetadataMatchGitHubSlug(repo, linkedRepo, issueUrl)
    if (repoMatch === true) {
      return issueNumber
    }
    if (repoMatch === false) {
      return null
    }
  }

  if (attachmentRepoId && effectiveRepoId) {
    return attachmentRepoId === effectiveRepoId ? issueNumber : null
  }
  return null
}
