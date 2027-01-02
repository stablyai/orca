import {
  isUnresolvedSshHostAlias,
  normalizeForgeWebHost
} from '../../git/remotes/git-remote-host-alias'
import {
  isSameCloneRemote,
  matchGitRemoteKeyParts,
  normalizeGitRemoteUrl,
  splitGitRemoteKey
} from '../../git/remotes/git-remote-identity'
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

function doesRepoMetadataMatchGitHubSlug(
  selectedRepo: Pick<Repo, 'gitRemoteIdentity' | 'upstream'>,
  slug: GitHubRepositoryIdentity,
  issueUrl?: string | null
): boolean | 'unknown' {
  const remote = selectedRepo.gitRemoteIdentity
  if (!remote) {
    return 'unknown'
  }
  const itemKey = githubRepoIdentityKey(slug)
  const remoteMatch = doesGitRemoteUrlMatchGitHubSlug({
    issueUrl,
    slug,
    remoteUrl: remote.remoteUrl,
    canonicalKey: remote.canonicalKey,
    webOrigin: remote.webOrigin
  })
  if (remoteMatch === true) {
    return true
  }
  if (selectedRepo.upstream?.owner && selectedRepo.upstream?.repo) {
    const remoteParts = splitGitRemoteKey(remote.canonicalKey, normalizeForgeWebHost)
    const remoteHttpHost =
      parseHttpEndpointHostPort(remote.remoteUrl) ??
      (remote.webOrigin ? parseHttpEndpointHostPort(remote.webOrigin) : null)
    const originHost =
      remoteHttpHost?.replace(/:443$/, '') ??
      (remoteParts && !isUnresolvedSshHostAlias(remoteParts.host) ? remoteParts.host : undefined)
    if (selectedRepo.upstream.host || originHost) {
      const upstreamKey = githubRepoIdentityKey({
        ...selectedRepo.upstream,
        host: selectedRepo.upstream.host ?? originHost
      })
      if (itemKey === upstreamKey) {
        return true
      }
    }
  }
  return remoteMatch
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
  remoteFetchUrls?: readonly string[]
}): number | null {
  const { meta, repoId, repo, remoteFetchUrls } = args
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

  if (remoteFetchUrls && remoteFetchUrls.length > 0) {
    let anyUnknown = false
    for (const remoteUrl of remoteFetchUrls) {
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
