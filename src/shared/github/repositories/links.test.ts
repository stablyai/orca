import { describe, expect, it } from 'vitest'
import { normalizeGitHubLinkQuery } from '../../new-workspace/github-links'
import { parseGitHubIssueOrPRLink, parseGitHubIssueOrPRNumber } from './links'

describe('GitHub issue and PR numbers', () => {
  it('rejects iids that are not positive safe integers', () => {
    for (const value of ['99999999999999999999', '#99999999999999999999']) {
      expect(parseGitHubIssueOrPRNumber(value)).toBeNull()
    }
    expect(
      parseGitHubIssueOrPRLink('https://github.com/o/r/issues/99999999999999999999')
    ).toBeNull()
    expect(normalizeGitHubLinkQuery('99999999999999999999').directNumber).toBeNull()
  })

  it('keeps ordinary issue and PR references', () => {
    expect(parseGitHubIssueOrPRNumber('42')).toBe(42)
    expect(parseGitHubIssueOrPRNumber('#42')).toBe(42)
    expect(parseGitHubIssueOrPRLink('https://github.com/o/r/pull/42')).toEqual({
      slug: { owner: 'o', repo: 'r', host: 'github.com' },
      type: 'pr',
      number: 42
    })
  })
})
