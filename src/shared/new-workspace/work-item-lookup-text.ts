import {
  findGitHubIssueOrPRLinkInText,
  parseGitHubIssueOrPRNumber
} from '../github/repositories/links'
import { parseGitLabIssueOrMRLink } from './gitlab-links'
import { parseJiraIssueUrl } from '../jira/jira-issue-url'

const LINEAR_ISSUE_URL_RE = /^https?:\/\/(?:www\.)?linear\.app\/[^/\s]+\/issue\/[^/\s]+(?:\/\S*)?$/i

/** Lookup references may be replaced by an auto-name; deliberate names may not. */
export function isWorkItemLookupText(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) {
    return false
  }
  return (
    parseGitHubIssueOrPRNumber(trimmed) !== null ||
    findGitHubIssueOrPRLinkInText(trimmed) !== null ||
    parseGitLabIssueOrMRLink(trimmed) !== null ||
    parseJiraIssueUrl(trimmed) !== null ||
    LINEAR_ISSUE_URL_RE.test(trimmed)
  )
}
