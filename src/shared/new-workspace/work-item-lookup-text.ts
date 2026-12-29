import {
  findGitHubIssueOrPRLinkInText,
  parseGitHubIssueOrPRNumber
} from '../github/repositories/links'
import { parseGitLabIssueOrMRLink } from './gitlab-links'
import { parseLinearIssueUrlIntent } from '../linear/links'
import { findLinkInText } from '../text/link-in-text'
import { parseJiraIssueUrl } from '../jira/jira-issue-url'

const LINEAR_ISSUE_URL_RE = /^https?:\/\/(?:www\.)?linear\.app\/[^/\s]+\/issue\/[^/\s]+(?:\/\S*)?$/i

// Jira keys end in digits. Keep this boundary local so titles like /wiki/2024年 stay intact.
const JIRA_KEY_BEFORE_CJK =
  /(\/browse\/\w+-\d+)(?:[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}][\u30FC\uFF70]*)+$/iu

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
    findLinkInText(trimmed, (url) => parseJiraIssueUrl(url.replace(JIRA_KEY_BEFORE_CJK, '$1'))) !==
      null ||
    LINEAR_ISSUE_URL_RE.test(trimmed)
  )
}
