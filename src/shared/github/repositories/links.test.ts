import { describe, expect, it } from 'vitest'
import { parseGitHubIssueOrPRLink, parseGitHubIssueOrPRNumber } from './links'

describe('GitHub issue and PR link ownership', () => {
  it.each([
    'https://bitbucket.org/acme/app/issues/12',
    'https://www.bitbucket.org/acme/app/issues/12',
    'https://gitlab.com/group/app/issues/12',
    'https://codeberg.org/acme/app/issues/12'
  ])('does not claim the known non-GitHub forge URL %s', (url) => {
    expect(parseGitHubIssueOrPRLink(url)).toBeNull()
    expect(parseGitHubIssueOrPRNumber(url)).toBeNull()
  })

  it('keeps GitHub.com, .ghe.com and self-hosted enterprise hosts', () => {
    for (const [url, host] of [
      ['https://www.github.com/acme/app/issues/12', 'github.com'],
      ['https://acme.ghe.com/acme/app/issues/12', 'acme.ghe.com'],
      ['https://ghe.example.com/acme/app/pull/7', 'ghe.example.com']
    ] as const) {
      expect(parseGitHubIssueOrPRLink(url), url).toMatchObject({
        slug: { owner: 'acme', repo: 'app', host },
        number: url.endsWith('7') ? 7 : 12
      })
      expect(parseGitHubIssueOrPRNumber(url), url).toBe(url.endsWith('7') ? 7 : 12)
    }
  })
})
