import { expect, it } from 'vitest'
import { findGitHubIssueOrPRLinkInText } from './links'
import { parseLinearIssueUrlIntent } from '../../linear/links'
import { parseGitLabIssueOrMRLink } from '../../new-workspace/gitlab-links'
import { findLinkInText } from '../../text/link-in-text'
import { parseJiraIssueUrl } from '../../jira/jira-issue-url'
import { isWorkItemLookupText } from '../../new-workspace/work-item-lookup-text'

it.each([
  '**https://github.com/acme/app/issues/42**',
  'Fix **https://github.com/acme/app/issues/42** (see https://github.com/acme/app/issues/43)',
  'Fix *https://github.com/acme/app/issues/42*.',
  'Fix __https://github.com/acme/app/issues/42__',
  '***https://github.com/acme/app/issues/42***',
  '**https://github.com/acme/app/issues/42.**',
  '~~https://github.com/acme/app/issues/41~~ https://github.com/acme/app/issues/42',
  '**Fix https://github.com/acme/app/issues/42** then https://github.com/acme/app/issues/43',
  '请修复 https://github.com/acme/app/issues/42，参考 https://github.com/acme/app/issues/43',
  '请修复 https://github。com/acme/app/issues/42，参考 https://github.com/acme/app/issues/43',
  'https://github.com/acme/app/issues/42已修复'
])('links the first issue, not a later one, in %s', (text) => {
  expect(findGitHubIssueOrPRLinkInText(text)).toEqual({
    slug: { host: 'github.com', owner: 'acme', repo: 'app' },
    type: 'issue',
    number: 42
  })
})

it.each([
  'Fix https://gitlab.com/acme/shop/-/issues/7.',
  'Fix **https://gitlab.com/acme/shop/-/issues/7** then https://gitlab.com/acme/shop/-/issues/8',
  '请修复 https://gitlab.com/acme/shop/-/issues/7，谢谢',
  'https://github.com/acme/app/issues/42 (moved to https://gitlab.com/acme/shop/-/issues/7)'
])('finds the first GitLab issue in %s', (text) => {
  expect(findLinkInText(text, parseGitLabIssueOrMRLink)).toEqual({
    slug: { host: 'gitlab.com', path: 'acme/shop' },
    type: 'issue',
    number: 7
  })
})

it.each([
  'Fix https://linear.app/acme/issue/ENG-1/checkout-fails, please',
  '[ENG-1](https://linear.app/acme/issue/ENG-1/checkout-fails) and https://linear.app/other/issue/ENG-2'
])('finds the first Linear issue in %s', (text) => {
  expect(findLinkInText(text, parseLinearIssueUrlIntent)).toEqual({
    identifier: 'ENG-1',
    organizationUrlKey: 'acme'
  })
})

it.each([
  'Fix https://acme.atlassian.net/browse/ENG-123.',
  'Fix **https://acme.atlassian.net/browse/ENG-123** then https://acme.atlassian.net/browse/ENG-456',
  'Fix https://acme.atlassian.net/jira/software/projects/ENG/boards/1?selectedIssue=ENG-123, please',
  '请修复 https://acme.atlassian.net/browse/ENG-123，谢谢'
])('finds the first Jira issue and treats %s as lookup text', (text) => {
  expect(findLinkInText(text, parseJiraIssueUrl)).toEqual({
    issueKey: 'ENG-123',
    origin: 'https://acme.atlassian.net',
    sitePath: ''
  })
  expect(isWorkItemLookupText(text)).toBe(true)
})
