import type { JiraIssue } from './jira-types'
import { parseJiraIssueUrl } from './jira-issue-url'
import {
  buildJiraIssueKeysJql,
  buildJiraTextMatchJql,
  isBareJiraIssueNumber,
  listJiraIssueKeyCandidates,
  mayBeJql
} from './jira-search-input-jql'
import { parseJiraStatusError } from './jira-status-error'

export type JiraJqlRejection = {
  /** Jira's reason; '' when it gave none. */
  reason: string
  /** The input was written as JQL, so the reason matters more than the text matches. */
  likelyTypo: boolean
}

export type JiraInputSearchResult = {
  issues: JiraIssue[]
  /** Set when Jira rejected the input as JQL and text matches are shown instead. */
  jqlRejection: JiraJqlRejection | null
}

/** Jira's reason when it rejected the request as malformed (HTTP 400); null for other failures. */
export function getJiraBadRequestReason(error: unknown): string | null {
  const status = error instanceof Error ? parseJiraStatusError(error.message) : null
  return status?.code === 400 ? status.details : null
}

const MAX_KEY_LOOKUPS = 5

export async function searchJiraIssuesByKeyOrText(
  input: string,
  search: (jql: string) => Promise<JiraIssue[]>,
  projectKeys?: readonly string[]
): Promise<JiraIssue[]> {
  const link = parseJiraIssueUrl(input)
  if (link) {
    const found = await searchJiraIssueKeys([link.issueKey], search)
    const issues = found.filter((issue) => {
      const own = parseJiraIssueUrl(issue.url)
      return own?.origin === link.origin && own.sitePath === link.sitePath
    })
    return includeJiraTextMatches(input, search, issues)
  }
  const issues = await searchJiraIssueKeys(listJiraIssueKeyCandidates(input, projectKeys), search)
  return includeJiraTextMatches(input, search, issues)
}

export async function searchJiraIssueKeys(
  keys: string[],
  search: (jql: string) => Promise<JiraIssue[]>
): Promise<JiraIssue[]> {
  for (let lookup = 0; lookup < MAX_KEY_LOOKUPS && keys.length > 0; lookup += 1) {
    try {
      return await search(buildJiraIssueKeysJql(keys))
    } catch (error) {
      // Key-shaped text such as utf-8 can yield a 400; it doesn't rule out a text match.
      const reason = getJiraBadRequestReason(error)
      if (reason === null) {
        throw error
      }
      // Why: Server/DC rejects all of `key in (…)` over one missing key, naming it; retry the rest.
      const remaining = keys.filter((key) => !reason.includes(`'${key}'`))
      if (remaining.length === keys.length) {
        break
      }
      keys = remaining
    }
  }
  return []
}

export async function includeJiraTextMatches(
  input: string,
  search: (jql: string) => Promise<JiraIssue[]>,
  issues: JiraIssue[]
): Promise<JiraIssue[]> {
  const textJql = buildJiraTextMatchJql(input)
  if (issues.length) {
    if (!isBareJiraIssueNumber(input)) {
      return issues
    }
    const textIssues = await search(textJql).catch(() => [])
    const found = new Set(issues.map((issue) => issue.url))
    return [...issues, ...textIssues.filter((issue) => !found.has(issue.url))]
  }
  // Why: the runtime RPC rejects empty JQL.
  return textJql ? search(textJql) : []
}

/** Search what a user typed: a key or text, or JQL that falls back to text when Jira rejects it. */
export async function searchJiraIssuesByInput(
  query: string,
  search: (jql: string) => Promise<JiraIssue[]>,
  mode: 'input' | 'jql' = 'input',
  projectKeys?: readonly string[]
): Promise<JiraInputSearchResult> {
  const trimmed = query.trim()
  if (mode === 'jql') {
    return { issues: await search(trimmed), jqlRejection: null }
  }
  if (parseJiraIssueUrl(trimmed)) {
    return {
      issues: await searchJiraIssuesByKeyOrText(trimmed, search, projectKeys),
      jqlRejection: null
    }
  }
  if (!mayBeJql(trimmed)) {
    return {
      issues: await searchJiraIssuesByKeyOrText(trimmed, search, projectKeys),
      jqlRejection: null
    }
  }
  try {
    return { issues: await search(trimmed), jqlRejection: null }
  } catch (jqlError) {
    // Why: only a 400 means Jira couldn't use the query; auth, rate-limit and outages must surface.
    const reason = getJiraBadRequestReason(jqlError)
    // Input with a JQL operator is never key-shaped, so the retry is a plain text search.
    const textJql = buildJiraTextMatchJql(trimmed)
    if (reason === null || !textJql) {
      throw jqlError
    }
    const issues = await search(textJql).catch((textError: unknown) => {
      // Why: if Jira rejects the text too, the JQL reason is the useful one.
      throw getJiraBadRequestReason(textError) === null ? textError : jqlError
    })
    // Why: `=` almost never appears in a plain search (`~`, `<`, `>` do: `~/.zshrc`, `<br>`).
    return { issues, jqlRejection: { reason, likelyTypo: trimmed.includes('=') } }
  }
}
