import { soleLinkField } from '../text/link-in-text'
import type { JiraIssue, JiraSite } from './jira-types'

export type ParsedJiraIssueUrl = {
  issueKey: string
  origin: string
  sitePath: string
}

export const JIRA_ISSUE_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*-\d+$/

export function isJiraCloudHostname(hostname: string): boolean {
  return /\.(atlassian\.net|jira\.com)$/i.test(hostname)
}

export function normalizeJiraSiteUrl(siteUrl: string): string {
  const trimmed = siteUrl.trim()
  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  const url = new URL(withProtocol)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Enter an HTTP or HTTPS Jira site URL without credentials.')
  }
  // A Cloud site has no context path, so a path here comes from a pasted page address.
  url.pathname = isJiraCloudHostname(url.hostname) ? '' : url.pathname.replace(/\/+$/, '')
  url.search = ''
  url.hash = ''
  return url.toString().replace(/\/$/, '')
}

export function parseJiraIssueUrl(value: string): ParsedJiraIssueUrl | null {
  let url: URL
  try {
    url = new URL(soleLinkField(value))
  } catch {
    return null
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username.length > 0 ||
    url.password.length > 0
  ) {
    return null
  }
  const route = matchIssueRoute(url)
  if (!route || !JIRA_ISSUE_KEY_PATTERN.test(route.issueKey)) {
    return null
  }
  return {
    issueKey: route.issueKey.toUpperCase(),
    origin: url.origin.toLowerCase(),
    sitePath: normalizeSitePath(route.sitePath, url.hostname)
  }
}

// Where Jira's own routes begin: Cloud's /jira/<product>/..., Server/DC's /secure/..., or /projects/....
const JIRA_ROUTE_START = /^(.*?)(?:\/jira\/(?!secure\/|projects\/)|\/secure\/|(?=\/projects\/))/i
// Navigator: /issues or /issues/KEY at the root or under one context path; deeper paths are git tree
// views, and lowercase slugs are not keys.
const JIRA_NAVIGATOR_ROUTE = /^((?:\/[^/]+)?)\/issues(?:\/([A-Z][A-Z0-9_]*-\d+))?\/*$/
// /browse/KEY, or the service desk customer portal's /servicedesk/customer/portal/<id>/KEY.
const JIRA_ISSUE_PAGE_ROUTE = /^(.*)\/(?:browse|servicedesk\/customer\/portal\/\d+)\/([^/]+)\/*$/i

function matchIssueRoute(url: URL): { issueKey: string; sitePath: string } | null {
  const issuePage = url.pathname.match(JIRA_ISSUE_PAGE_ROUTE)
  if (issuePage) {
    return { issueKey: issuePage[2], sitePath: issuePage[1] }
  }
  // Board, list and navigator views keep the open issue in ?selectedIssue=; issue views and service desk queues end the path with it.
  const navigatorRoute = url.pathname.match(JIRA_NAVIGATOR_ROUTE)
  if (navigatorRoute) {
    const issueKey = navigatorRoute[2] ?? url.searchParams.get('selectedIssue')
    return issueKey ? { issueKey, sitePath: navigatorRoute[1] } : null
  }
  const start = url.pathname.match(JIRA_ROUTE_START)
  if (!start) {
    return null
  }
  const rest = url.pathname.slice(start[0].length)
  const issueKey =
    rest.match(
      /(?:^|\/)projects\/[^/]+\/(?:issues|queues\/(?:custom\/\d+|issue))\/([^/]+)\/*$/i
    )?.[1] ??
    url.searchParams.get('selectedIssue') ??
    (/^ViewIssue\.jspa$/i.test(rest) ? url.searchParams.get('key') : null)
  return issueKey ? { issueKey, sitePath: start[1] } : null
}

export function getMatchingJiraSites(
  parsed: ParsedJiraIssueUrl,
  sites: readonly JiraSite[]
): JiraSite[] {
  return sites.filter((site) => {
    const identity = getJiraSiteIdentity(site.siteUrl)
    return (
      identity !== null &&
      identity.origin === parsed.origin &&
      identity.sitePath === parsed.sitePath
    )
  })
}

export function isResolvedJiraIssueMatch(
  site: JiraSite,
  issue: Pick<JiraIssue, 'key' | 'siteId' | 'url'>
): boolean {
  // Jira resolves old keys after a move and returns the current key on the same site.
  const canonical = parseJiraIssueUrl(issue.url)
  return (
    issue.siteId === site.id &&
    canonical !== null &&
    canonical.issueKey === issue.key.toUpperCase() &&
    getMatchingJiraSites(canonical, [site]).length === 1
  )
}

function getJiraSiteIdentity(
  value: string
): Pick<ParsedJiraIssueUrl, 'origin' | 'sitePath'> | null {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.search.length > 0 ||
    url.hash.length > 0
  ) {
    return null
  }
  return {
    origin: url.origin.toLowerCase(),
    sitePath: normalizeSitePath(url.pathname, url.hostname)
  }
}

function normalizeSitePath(pathname: string, hostname: string): string {
  const trimmed = pathname.replace(/\/+$/g, '')
  // Jira Cloud's UI links issues as /jira/browse/KEY; Cloud sites have no context path.
  if (/^\/jira$/i.test(trimmed) && isJiraCloudHostname(hostname)) {
    return ''
  }
  return trimmed === '/' ? '' : trimmed
}
