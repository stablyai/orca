import { soleLinkField } from '../text/link-in-text'
import { openItemUrl } from '../text/open-item-url'
import { isPositiveSafeInteger } from '../validation/positive-safe-integer'

// Use /-/ as the GitLab signal across self-hosted instances and nested groups. Both /issues and modern /work_items name issues;
// /merge_requests names MRs, regardless of host.
const GL_ITEM_PATH_RE = /\/(?:issues|work_items|merge_requests)\/(\d+)(?:\/.*)?$/i
// A project path has no `:` or `%`; one there means other pasted text comes before the GitLab link.
const GL_ITEM_PATH_FULL_RE = /^\/([^:%]+)\/-\/(issues|work_items|merge_requests)\/(\d+)(?:\/.*)?$/i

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

/** Accept bare, #issue, !MR numbers or any-host GitLab issue/work_items/merge_requests URLs. */
export function parseGitLabIssueOrMRNumber(input: string): number | null {
  const trimmed = input.trim()
  if (!trimmed) {
    return null
  }

  // Accept GitLab’s copied #issue and !MR references.
  const numeric = trimmed.startsWith('#') || trimmed.startsWith('!') ? trimmed.slice(1) : trimmed
  if (/^\d+$/.test(numeric)) {
    return Number.parseInt(numeric, 10)
  }

  let url: URL
  try {
    url = openItemUrl(new URL(soleLinkField(trimmed)))
  } catch {
    return null
  }

  const match = GL_ITEM_PATH_RE.exec(toGitLabIssueRoutePath(url.pathname))
  if (!match) {
    return null
  }
  // Require GitLab’s /-/ separator or the basic issue pattern also accepts GitHub URLs.
  if (!url.pathname.includes('/-/')) {
    return null
  }
  return Number.parseInt(match[1], 10)
}

/** Read project host/path, iid and type from a recognizable GitLab work-item URL. */
export function parseGitLabIssueOrMRLink(input: string): {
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
    url = openItemUrl(new URL(soleLinkField(trimmed)))
  } catch {
    return null
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return null
  }

  const match = GL_ITEM_PATH_FULL_RE.exec(toGitLabIssueRoutePath(url.pathname))
  if (!match) {
    return null
  }

  const path = match[1]
  const number = Number(match[3])
  // Projects require group/project, unlike single-segment user/group roots.
  if (!path.includes('/') || !isPositiveSafeInteger(number)) {
    return null
  }

  return {
    slug: { host: url.host === 'www.gitlab.com' ? 'gitlab.com' : url.host, path },
    type: match[2].toLowerCase() === 'merge_requests' ? 'mr' : 'issue',
    number
  }
}

function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/** Issue web URL on the slug's own host; self-hosted is the normal case, so never default it. */
export function buildGitLabIssueUrl(slug: ProjectSlug, number: number): string | null {
  if (!slug.host || !slug.path) {
    return null
  }
  // Parsed slugs keep URL.pathname's encoding; decode first so `%73` is not re-encoded to `%2573`.
  const path = slug.path
    .split('/')
    .map((segment) => encodeURIComponent(decodePathSegment(segment)))
    .join('/')
  return `https://${slug.host}/${path}/-/issues/${number}`
}
