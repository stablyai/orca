// Share URL parsing between main terminal side-effect PR facts and renderer link pickers.
import { getPublicForgeProviderForHost } from '../../git/remotes/public-forge-host'
import { isBackslashEscaped, splitAtProseUrlTerminators } from '../../text/prose-url-boundary'

const GH_ITEM_PATH_RE = /^\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)(?:\/.*)?$/i
// Stops at wrappers (`<url>`, quotes, `[text](url)`) and leaves trailing sentence punctuation out.
const HTTP_URL_IN_TEXT_RE =
  /https?:\/\/(?:\[[\da-f:.]+\]|[^\s/<>()[\]"'`])+\/[^\s<>()[\]"'`]*[^\s<>()[\]"'`,.;:!?}]/gi

const ITEM_NUMBER_WITH_EMPHASIS_RE = /\d(\*{1,2}|_{1,2})$/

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
  return /^(?:www\.)?github\.com\//i.test(value)
}

function parseHttpUrl(value: string): URL | null {
  try {
    const url = new URL(isSchemelessGitHubUrl(value) ? `https://${value}` : value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null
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

function trimPairedEmphasis(match: RegExpExecArray): string {
  const url = match[0]
  const closer = ITEM_NUMBER_WITH_EMPHASIS_RE.exec(url)?.[1]
  if (!closer) {
    return url
  }

  const start = match.index - closer.length
  const text = match.input
  if (
    start < 0 ||
    !text.startsWith(closer, start) ||
    text[start - 1] === closer[0] ||
    isBackslashEscaped(text, start)
  ) {
    return url
  }
  // An underscore cannot open emphasis inside a word.
  const before = text.slice(Math.max(0, start - 2), start)
  if (closer[0] === '_' && before && !/[\s\p{P}\p{S}]$/u.test(before)) {
    return url
  }
  return url.slice(0, -closer.length)
}

/** Parse text that is, or contains, a GitHub issue/PR URL; the first one wins. */
export function findGitHubIssueOrPRLinkInText(input: string): GitHubIssueOrPRLink | null {
  const direct = parseGitHubIssueOrPRLink(input)
  if (direct) {
    return direct
  }
  // URL hosts may use the full stops as dots; escaped to keep this chunk one-byte in V8.
  const normalized = input.replace(/https?:\/\/[^\s/?#]+/gi, (authority) =>
    authority.replace(/[\u3002\uFF0E\uFF61]/g, '.')
  )
  const segments = splitAtProseUrlTerminators(normalized)
  for (let i = 0; i < segments.length; i += 2) {
    for (const match of segments[i].matchAll(HTTP_URL_IN_TEXT_RE)) {
      const link = parseGitHubIssueOrPRLink(trimPairedEmphasis(match))
      if (link) {
        return link
      }
    }
  }
  return null
}
