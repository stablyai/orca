import {
  findGitHubIssueOrPRLinkInText,
  parseGitHubIssueOrPRNumber
} from '../github/repositories/links'
import { parseGitLabIssueOrMRLink } from './gitlab-links'
import { parseLinearIssueUrlIntent } from '../linear/links'
import { findLinkInText } from '../text/link-in-text'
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
    findLinkInText(trimmed, parseGitLabIssueOrMRLink) !== null ||
    findLinkInText(trimmed, parseLinearIssueUrlIntent) !== null ||
    findLinkInText(trimmed, parseJiraIssueUrl) !== null ||
    LINEAR_ISSUE_URL_RE.test(trimmed)
  )
}
