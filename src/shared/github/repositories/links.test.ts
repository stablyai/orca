import { expect, it } from 'vitest'
import { findGitHubIssueOrPRLinkInText } from './links'

it.each([
  '**https://github.com/acme/app/issues/42**',
  'Fix **https://github.com/acme/app/issues/42** (see https://github.com/acme/app/issues/43)',
  'Fix *https://github.com/acme/app/issues/42*.',
  'Fix __https://github.com/acme/app/issues/42__',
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
  'https://github.com/acme/app/issues/42*',
  '\\**https://github.com/acme/app/issues/42**',
  '*https://github.com/acme/app/issues/42**',
  '**https://github.com/acme/app/issues/42*',
  '修复_https://github.com/acme/app/issues/42_'
])('skips an invalid emphasis pair in %s', (first) => {
  const link = findGitHubIssueOrPRLinkInText(`${first} https://github.com/acme/app/issues/43`)
  expect(link?.number).toBe(43)
})

it('skips a URL after struck-through text when it ends in tildes', () => {
  const link = findGitHubIssueOrPRLinkInText(
    '~~old~~https://github.com/a/b/issues/42~~ https://github.com/a/b/issues/43'
  )
  expect(link?.number).toBe(43)
})

it('preserves underscores inside an italicized pull request URL', () => {
  expect(findGitHubIssueOrPRLinkInText('_https://github.com/my-org/my_repo/pull/42_')).toEqual({
    slug: { host: 'github.com', owner: 'my-org', repo: 'my_repo' },
    type: 'pr',
    number: 42
  })
})
