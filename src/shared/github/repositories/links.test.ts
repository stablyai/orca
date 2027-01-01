import { expect, it } from 'vitest'
import {
  findGitHubIssueOrPRLinkInText,
  parseGitHubIssueOrPRLink,
  parseGitHubIssueOrPRNumber
} from './links'
import { parseLinearIssueUrlIntent } from '../../linear/links'
import { parseGitLabIssueOrMRLink } from '../../new-workspace/gitlab-links'
import { findLinkInText } from '../../text/link-in-text'
import { isWorkItemLookupText } from '../../new-workspace/work-item-lookup-text'

it.each([
  '|https://github.com/acme/app/issues/42|https://github.com/acme/app/issues/43|',
  'https://github.com/acme/app/issues/42,https://github.com/acme/app/issues/43',
  'See https://github.com/acme/app/issues/42;https://github.com/acme/app/issues/43 and https://github.com/acme/app/issues/44',
  '|Task|https://github.com/acme/app/issues/42| https://github.com/acme/app/issues/43 |',
  '**https://github.com/acme/app/issues/42**',
  'Fix **https://github.com/acme/app/issues/42** (see https://github.com/acme/app/issues/43)',
  'Fix github.com/acme/app/issues/42 (see https://github.com/acme/app/issues/43)',
  'Fix **github.com/acme/app/issues/42** (see https://github.com/acme/app/issues/43)',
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

it('recognizes bare GitHub links typed with CJK punctuation without splitting hostnames', () => {
  expect(parseGitHubIssueOrPRLink('github。com/acme/app/issues/42')).toEqual({
    slug: { host: 'github.com', owner: 'acme', repo: 'app' },
    type: 'issue',
    number: 42
  })
  expect(
    findGitHubIssueOrPRLinkInText('问题：**www．github｡com/acme/app/pull/7**，请查看')?.number
  ).toBe(7)
  expect(
    findGitHubIssueOrPRLinkInText('https://work。github.com/acme/app/issues/5')?.slug.host
  ).toBe('work.github.com')
})

it('keeps a number from the next spreadsheet cell out of a GitHub pull request', () => {
  const row = 'https://github.com/acme/app/pull/42\t2'
  expect(findGitHubIssueOrPRLinkInText(row)?.number).toBe(42)
  expect(parseGitHubIssueOrPRLink(row)?.number).toBe(42)
  expect(parseGitHubIssueOrPRNumber(row)).toBe(42)
  expect(parseGitHubIssueOrPRNumber('42\t2')).toBeNull()
})

it('keeps the number of a pull request tab link followed by another cell', () => {
  const row = 'https://github.com/acme/app/pull/42/files\tFix login'
  expect(parseGitHubIssueOrPRLink(row)?.number).toBe(42)
})

it('keeps a link whose repository name contains github.com', () => {
  const text =
    'Fix https://github.com/acme/my_github.com/issues/42, not https://github.com/acme/app/issues/43'
  expect(findGitHubIssueOrPRLinkInText(text)?.slug.repo).toBe('my_github.com')
})

it('keeps a scheme-less issue link separate from a number on the next line', () => {
  expect(findGitHubIssueOrPRLinkInText('\ngithub.com/acme/app/issues/42\r\n7')?.number).toBe(42)
})

it.each([
  'Fix https://gitlab.com/acme/shop/-/issues/7.',
  'https://gitlab.com/acme/shop/-/issues/7\t10',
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

it('reads the issue that is open beside a GitHub project board or a GitLab list', () => {
  const board = 'https://github.com/orgs/acme/projects/3/views/1?pane=issue&itemId=9'
  expect(parseGitHubIssueOrPRLink(`${board}&issue=acme%7Capp%7C42`)).toEqual({
    slug: { host: 'github.com', owner: 'acme', repo: 'app' },
    type: 'issue',
    number: 42
  })
  expect(parseGitHubIssueOrPRLink(board)).toBeNull()
  const show = btoa(JSON.stringify({ iid: '7', full_path: 'acme/shop', id: 5 }))
  expect(
    parseGitLabIssueOrMRLink(`https://gitlab.com/groups/acme/-/work_items?show=${show}`)
  ).toEqual({ slug: { host: 'gitlab.com', path: 'acme/shop' }, type: 'issue', number: 7 })
  expect(parseGitLabIssueOrMRLink('https://gitlab.com/groups/acme/-/work_items?show=x')).toBeNull()
  // An epic has no project page, also when it belongs to a subgroup of the list's group.
  for (const list of ['acme/shop/-/work_items', 'acme/-/epics', 'acme/-/epic_boards/3']) {
    expect(parseGitLabIssueOrMRLink(`https://gitlab.com/groups/${list}?show=${show}`)).toBeNull()
  }
  // A server in a subfolder: `show` leaves the folder out, so the issue's page is not known.
  expect(
    parseGitLabIssueOrMRLink(`https://example.com/gitlab/groups/acme/-/work_items?show=${show}`)
  ).toBeNull()
})

it.each([
  'Fix https://linear.app/acme/issue/ENG-1/checkout-fails, please',
  'https://linear.app/acme/issue/ENG-1\n35',
  '[ENG-1](https://linear.app/acme/issue/ENG-1/checkout-fails) and https://linear.app/other/issue/ENG-2'
])('finds the first Linear issue in %s', (text) => {
  expect(findLinkInText(text, parseLinearIssueUrlIntent)).toEqual({
    identifier: 'ENG-1',
    organizationUrlKey: 'acme'
  })
})

it.each([
  'Fix https://acme.atlassian.net/browse/ENG-123.',
  'Fix https://acme.atlassian.net/browse/ENG-123已修复',
  'Fix https://acme.atlassian.net/browse/ENG-123エラー',
  'Fix https://acme.atlassian.net/browse/ENG-123的bug2',
  'Fix https://acme.atlassian.net/browse/ENG-123〆切',
  'Fix https://acme.atlassian.net/jira/software/projects/ENG/boards/1?selectedIssue=ENG-123, please'
])('treats %s as lookup text', (text) => {
  expect(isWorkItemLookupText(text)).toBe(true)
})

it.each(['⺀', 'ー', 'ｰ', '日本語.html'])('keeps Jira suffix %s out of lookup text', (suffix) => {
  expect(isWorkItemLookupText(`https://example.com/browse/ENG-123${suffix}`)).toBe(false)
})
