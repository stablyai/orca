import { parseGitHubIssueOrPRLink, parseGitHubIssueOrPRNumber } from '../github/repositories/links'
import { parseGitLabIssueOrMRLink } from './gitlab-links'
import { parseJiraIssueUrl } from '../jira/jira-issue-url'
import { parseLinearIssueInput } from '../linear/links'

const HTTP_URL_PREFIX_RE = /^https?:\/\//i
const GITHUB_ITEM_URL_IN_TEXT_RE =
  /https?:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+\/(?:issues|pull)\/\d+[^\s]*/i
const TRAILING_URL_PUNCTUATION_RE = /[),.;:!?]+$/

function hasGitHubLookup(value: string): boolean {
  if (parseGitHubIssueOrPRNumber(value) !== null || parseGitHubIssueOrPRLink(value) !== null) {
    return true
  }
  const embedded = GITHUB_ITEM_URL_IN_TEXT_RE.exec(value)?.[0]
  return embedded
    ? parseGitHubIssueOrPRLink(embedded.replace(TRAILING_URL_PUNCTUATION_RE, '')) !== null
    : false
}

/** Lookup references may be replaced by an auto-name; deliberate names may not. */
export function isWorkItemLookupText(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) {
    return false
  }
  return (
    hasGitHubLookup(trimmed) ||
    parseGitLabIssueOrMRLink(trimmed) !== null ||
    parseJiraIssueUrl(trimmed) !== null ||
    // The canonical parser also accepts bare identifiers, which a deliberate
    // workspace name may legitimately be; only URLs count as lookup text.
    (HTTP_URL_PREFIX_RE.test(trimmed) && parseLinearIssueInput(trimmed) !== null)
  )
}
