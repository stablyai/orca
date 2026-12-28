import { expect, it } from 'vitest'
import { findGitHubIssueOrPRLinkInText } from './links'

it.each([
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
