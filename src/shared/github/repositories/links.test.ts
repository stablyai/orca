import { describe, expect, it } from 'vitest'
import { parseGitHubIssueOrPRLink } from './links'

describe('parseGitHubIssueOrPRLink', () => {
  it.each([
    ['github.com/acme/app/pull/12', 'pr', 'github.com'],
    ['www.github.com/acme/app/issues/12/', 'issue', 'www.github.com'],
    ['https://github.com/acme/app/pull/12', 'pr', 'github.com']
  ])('reads %s', (input, type, host) => {
    expect(parseGitHubIssueOrPRLink(input)).toEqual({
      slug: { owner: 'acme', repo: 'app', host },
      type,
      number: 12
    })
  })

  it.each([
    'acme/app/pull/12',
    'notgithub.com/acme/app/pull/12',
    'ftp://github.com/acme/app/pull/12'
  ])('ignores %s', (input) => {
    expect(parseGitHubIssueOrPRLink(input)).toBeNull()
  })
})
