import { describe, expect, it } from 'vitest'
import { findGitHubIssueOrPRLinkInText } from './links'

describe('findGitHubIssueOrPRLinkInText', () => {
  it.each([
    '请修复 https://github.com/acme/app/issues/42，参考 https://github.com/acme/app/issues/43',
    '请修复 https://github。com/acme/app/issues/42，参考 https://github.com/acme/app/issues/43',
    '请查看 https://github．com/acme/app/issues/42。详情见评论',
    'https://github.com/acme/app/issues/42已修复'
  ])('returns the first issue in %s', (text) => {
    expect(findGitHubIssueOrPRLinkInText(text)).toEqual({
      slug: { host: 'github.com', owner: 'acme', repo: 'app' },
      type: 'issue',
      number: 42
    })
  })

  it.each([
    '请看“https://github.com/acme/app/pull/17”',
    '请看 https://github｡com/acme/app/pull/17。',
    '请看 https://github.com/acme/app/pull/17…'
  ])('extracts the pull request in %s', (text) => {
    expect(findGitHubIssueOrPRLinkInText(text)).toEqual({
      slug: { host: 'github.com', owner: 'acme', repo: 'app' },
      type: 'pr',
      number: 17
    })
  })
})
