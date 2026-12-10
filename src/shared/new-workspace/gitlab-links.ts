import { getPublicForgeProviderForHost } from '../git/remotes/public-forge-host'
import { isPositiveSafeInteger } from '../validation/positive-safe-integer'
import { isWorkItemLinkQueryTooLarge } from './work-item-link-query-bounds'

// Both /issues and modern /work_items name issues; /merge_requests names MRs.
const GL_SCOPED_ITEM_PATH_RE = /^\/(.+?)\/-\/(issues|work_items|merge_requests)\/(\d+)(?:\/.*)?$/i
const GL_LEGACY_ITEM_PATH_RE = /^\/(.+?)\/(issues|work_items|merge_requests)\/(\d+)(?:\/.*)?$/i

export type GitLabLinkParseOptions = {
  /** Allow legacy self-hosted `/issues/<iid>` URLs without `/-/` only in explicit GitLab contexts. */
  allowLegacyIssuePath?: boolean
}

/** GitLab also serves an issue at /-/issues/incident/<iid>; rewrite it to the /-/issues/<iid> route. */
export function toGitLabIssueRoutePath(pathname: string): string {
  return pathname.replace(/\/-\/issues\/incident\/(?=\d)/, '/-/issues/')
}

export type ProjectSlug = {
  /** GitLab hostname, preserving self-hosted instances from pasted URLs. */
  host: string
  /** Full GitLab project path including any nested groups. */
  path: string
}

export type GitLabLinkQuery = {
  query: string
  directNumber: number | null
  tooLarge?: boolean
}

function parsePositiveSafeInt(raw: string): number | null {
  if (!/^\d+$/.test(raw)) {
    return null
  }
  const number = Number(raw)
  return isPositiveSafeInteger(number) ? number : null
}

/** Accept bare, #issue, !MR numbers or any-host GitLab issue/work_items/merge_requests URLs. */
export function parseGitLabIssueOrMRNumber(
  input: string,
  options?: GitLabLinkParseOptions
): number | null {
  const trimmed = input.trim()
  if (!trimmed) {
    return null
  }

  // Accept GitLab’s copied #issue and !MR references.
  const numeric = trimmed.startsWith('#') || trimmed.startsWith('!') ? trimmed.slice(1) : trimmed
  const parsed = parsePositiveSafeInt(numeric)
  if (parsed !== null) {
    return parsed
  }

  return parseGitLabIssueOrMRLink(trimmed, options)?.number ?? null
}

/** Read project host/path, iid and type from a recognizable GitLab work-item URL. */
export function parseGitLabIssueOrMRLink(
  input: string,
  options?: GitLabLinkParseOptions
): {
  slug: ProjectSlug
  number: number
  type: 'issue' | 'mr'
} | null {
  const trimmed = input.trim()
  if (!trimmed) {
    return null
  }

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null
  }

  const publicProvider = getPublicForgeProviderForHost(url.host)
  const hostname = url.hostname.replace(/^www\./i, '').toLowerCase()
  if ((publicProvider && publicProvider !== 'gitlab') || hostname === 'linear.app') {
    return null
  }

  const pathname = toGitLabIssueRoutePath(url.pathname.replace(/\/+$/, ''))
  let match = GL_SCOPED_ITEM_PATH_RE.exec(pathname)
  let scoped = true
  if (!match) {
    match = GL_LEGACY_ITEM_PATH_RE.exec(pathname)
    scoped = false
  }
  if (!match) {
    return null
  }

  const path = match[1]
  // Reject malformed `/-/` tails in legacy capture and single-segment roots without group/project.
  if (
    path === '-' ||
    path.endsWith('/-') ||
    !path.includes('/') ||
    path.startsWith('/') ||
    path.endsWith('/') ||
    !path.split('/').every(Boolean)
  ) {
    return null
  }

  const kind = match[2].toLowerCase()
  if (
    !scoped &&
    kind === 'issues' &&
    publicProvider !== 'gitlab' &&
    !options?.allowLegacyIssuePath
  ) {
    return null
  }

  const number = parsePositiveSafeInt(match[3])
  if (number === null) {
    return null
  }

  return {
    slug: { host: url.host, path },
    type: kind === 'merge_requests' ? 'mr' : 'issue',
    number
  }
}

/** Resolve issue/MR numbers or GitLab URLs into search query and direct-number lookup. */
export function normalizeGitLabLinkQuery(raw: string): GitLabLinkQuery {
  if (isWorkItemLinkQueryTooLarge(raw)) {
    return { query: '', directNumber: null, tooLarge: true }
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return { query: '', directNumber: null }
  }

  const direct = parseGitLabIssueOrMRNumber(trimmed)
  if (direct !== null && !trimmed.startsWith('http')) {
    return { query: trimmed, directNumber: direct }
  }

  const link = parseGitLabIssueOrMRLink(trimmed, { allowLegacyIssuePath: true })
  if (!link) {
    return { query: trimmed, directNumber: null }
  }

  // Like GitHub, allow upstream numbers with differing fork/project slugs.
  return {
    query: trimmed,
    directNumber: link.number
  }
}
