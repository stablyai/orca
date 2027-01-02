// Share URL parsing between main terminal side-effect PR facts and renderer link pickers.
import { getPublicForgeProviderForHost } from '../../git/remotes/public-forge-host'
import { findLinkInText, soleLinkField } from '../../text/link-in-text'
import { openItemUrl } from '../../text/open-item-url'

const GH_ITEM_PATH_RE = /^\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)(?:\/.*)?$/i
// URL treats CJK full stops as dots inside a host. Keep them out of the leading
// punctuation so that e.g. work。github.com stays one host.
const GITHUB_HOST_PREFIX = /(?:www[.\u3002\uFF0E\uFF61])?github[.\u3002\uFF0E\uFF61]com\//
const SCHEMELESS_GITHUB_START_RE = new RegExp(`^${GITHUB_HOST_PREFIX.source}`, 'i')
const SCHEMELESS_GITHUB_IN_TEXT_RE = new RegExp(
  String.raw`(^|[\s<|"'\x60\p{Ps}\p{Pi}\u3001\uFF0C\uFF01\uFF1F\uFF1A\uFF1B\uFF64])([*_~]*)(${GITHUB_HOST_PREFIX.source})`,
  'giu'
)

export type RepoSlug = {
  owner: string
  repo: string
  host?: string
}

export type GitHubIssueOrPRLink = {
  slug: RepoSlug
  number: number
  type: 'issue' | 'pr'
}

export function buildGitHubRepoUrl(slug: RepoSlug | null | undefined): string | null {
  if (!slug?.owner || !slug.repo) {
    return null
  }
  // Preserve GHES identity instead of defaulting Enterprise links to github.com.
  const host = slug.host ?? 'github.com'
  return `https://${host}/${encodeURIComponent(slug.owner)}/${encodeURIComponent(slug.repo)}`
}

function matchGitHubItemPath(url: URL): RegExpExecArray | null {
  return GH_ITEM_PATH_RE.exec(url.pathname)
}

// A scheme-less github.com/... paste names the same page as its https:// URL.
export function isSchemelessGitHubUrl(value: string): boolean {
  return SCHEMELESS_GITHUB_START_RE.test(value)
}

function parseHttpUrl(value: string): URL | null {
  const link = soleLinkField(value)
  try {
    const url = new URL(isSchemelessGitHubUrl(link) ? `https://${link}` : link)
    return url.protocol === 'https:' || url.protocol === 'http:' ? openItemUrl(url) : null
  } catch {
    return null
  }
}

function parseGitHubItemNumber(value: string): number | null {
  const parsed = Number.parseInt(value, 10)
  return parsed > 0 ? parsed : null
}

function isKnownNonGitHubPublicForge(url: URL): boolean {
  const provider = getPublicForgeProviderForHost(url.host)
  return provider !== null && provider !== 'github'
}

/** Parse bare/# issue or PR numbers and full GitHub URLs. */
export function parseGitHubIssueOrPRNumber(input: string): number | null {
  const trimmed = input.trim()
  if (!trimmed) {
    return null
  }

  const numeric = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed
  if (/^\d+$/.test(numeric)) {
    return parseGitHubItemNumber(numeric)
  }

  const url = parseHttpUrl(trimmed)
  if (!url || isKnownNonGitHubPublicForge(url)) {
    return null
  }

  const match = matchGitHubItemPath(url)
  if (!match) {
    return null
  }

  return parseGitHubItemNumber(match[4])
}

/** Parse owner/repo/number from GitHub-shaped issue/PR URLs; return null for other inputs. */
export function parseGitHubIssueOrPRLink(input: string): GitHubIssueOrPRLink | null {
  const url = parseHttpUrl(input.trim())
  return url && !isKnownNonGitHubPublicForge(url) ? readGitHubItemLink(url) : null
}

/** Attachments saved as GitHub on another forge's host must keep naming their own repository, not the checkout's. */
export function parseSavedGitHubItemLink(savedUrl: string): GitHubIssueOrPRLink | null {
  const url = parseHttpUrl(savedUrl.trim())
  return url ? readGitHubItemLink(url) : null
}

function readGitHubItemLink(url: URL): GitHubIssueOrPRLink | null {
  const match = matchGitHubItemPath(url)
  if (!match) {
    return null
  }
  const number = parseGitHubItemNumber(match[4])
  if (number === null) {
    return null
  }

  return {
    // URL identity must preserve GHES server and non-default port; hostname would redirect API calls to 443.
    slug: {
      owner: match[1],
      repo: match[2],
      host: url.host === 'www.github.com' ? 'github.com' : url.host
    },
    type: match[3].toLowerCase() === 'pull' ? 'pr' : 'issue',
    number
  }
}

/** Parse text that is, or contains, a GitHub issue/PR URL; the first one wins. */
export function findGitHubIssueOrPRLinkInText(input: string): GitHubIssueOrPRLink | null {
  const normalized = input.replace(SCHEMELESS_GITHUB_IN_TEXT_RE, '$1$2https://$3')
  return findLinkInText(normalized, parseGitHubIssueOrPRLink)
}
