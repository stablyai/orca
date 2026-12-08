import type { HostedReviewRepositoryRoute } from './hosted-review-contracts'
import type { BaseRefSearchResult } from '../../repository/repo-types'

// Match one namespace so the branch name's own prefixes survive.
const QUALIFIED_BRANCH_PREFIX = /^refs\/(?:heads\/|remotes\/[^/]+\/)/

export function normalizeHostedReviewHeadRef(ref: string): string {
  return ref.trim().replace(QUALIFIED_BRANCH_PREFIX, '')
}

export function normalizeHostedReviewBaseRef(ref: string): string {
  const trimmed = ref.trim()
  return trimmed.startsWith('refs/')
    ? normalizeHostedReviewHeadRef(trimmed)
    : trimmed.replace(/^(?:origin|upstream)\//, '')
}

export function hostedReviewBaseNeedsExactRefSupport(ref: string): boolean {
  const branch = normalizeHostedReviewBaseRef(ref)
  return hostedReviewBaseNeedsRemoteNames(ref) || normalizeHostedReviewBaseRef(branch) !== branch
}

export function hostedReviewBaseNeedsRemoteNames(ref: string): boolean {
  return /^refs\/remotes\/[^/]+\/[^/]+\//.test(ref.trim())
}

export function hostedReviewBaseLabel(ref: string): string {
  return hostedReviewBaseNeedsRemoteNames(ref) ? ref.trim() : normalizeHostedReviewBaseRef(ref)
}

export function isCrossRepositoryReview(route?: HostedReviewRepositoryRoute): boolean {
  return route !== undefined && route.source !== route.target
}

export function hostedReviewBaseMatchesHead(
  base: string,
  head: string,
  route?: HostedReviewRepositoryRoute
): boolean {
  return (
    !isCrossRepositoryReview(route) &&
    !hostedReviewBaseNeedsRemoteNames(base) &&
    normalizeHostedReviewBaseRef(base) === normalizeHostedReviewHeadRef(head)
  )
}

export function hostedReviewBaseForGeneration(ref: string): string {
  const selector = ref.trim()
  return selector.startsWith('refs/') || hostedReviewBaseNeedsExactRefSupport(selector)
    ? selector
    : normalizeHostedReviewBaseRef(selector)
}

/** Exclude only a remote's direct symbolic HEAD, preserving branches like feature/HEAD. */
export function isRemoteHeadRef(
  ref: string,
  remotes: readonly string[] | ReadonlySet<string> = []
): boolean {
  if (!ref.endsWith('/HEAD')) {
    return false
  }
  const shortRef = ref.startsWith('refs/remotes/') ? ref.slice('refs/remotes/'.length) : ref
  if (shortRef === 'HEAD') {
    return false
  }
  const remote = shortRef.slice(0, -'/HEAD'.length)
  // An unconfigured remote is unambiguous only when its name is one segment.
  return (
    !remote.includes('/') || ('has' in remotes ? remotes.has(remote) : remotes.includes(remote))
  )
}

export function normalizeCreateReviewBaseSearchResults(
  results: readonly BaseRefSearchResult[]
): string[] {
  const seen = new Set<string>()
  const branches: string[] = []
  for (const result of results) {
    // APIs need branch names; detailed search resolves remote-qualified refs, including slash-containing remote names.
    const branch = result.localBranchName.trim() || normalizeHostedReviewBaseRef(result.refName)
    if (!branch || seen.has(branch)) {
      continue
    }
    seen.add(branch)
    // Keep literal names that would otherwise be read as remote shorthand or a namespace.
    branches.push(normalizeHostedReviewBaseRef(branch) === branch ? branch : `refs/heads/${branch}`)
  }
  return branches
}
