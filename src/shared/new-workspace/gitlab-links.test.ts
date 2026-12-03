import { describe, expect, it } from 'vitest'
import { parseGitLabIssueOrMRLink, parseGitLabIssueOrMRNumber } from './gitlab-links'

describe('parseGitLabIssueOrMRLink', () => {
  it('parses modern /-/ issues, work_items, and merge_requests URLs including nested groups', () => {
    expect(
      parseGitLabIssueOrMRLink('https://gitlab.example.com:8443/g/sub/proj/-/issues/3#note_1')
    ).toEqual({
      slug: { host: 'gitlab.example.com:8443', path: 'g/sub/proj' },
      type: 'issue',
      number: 3
    })
    expect(parseGitLabIssueOrMRLink('https://gitlab.example.com/g/proj/-/work_items/9')).toEqual({
      slug: { host: 'gitlab.example.com', path: 'g/proj' },
      type: 'issue',
      number: 9
    })
    expect(
      parseGitLabIssueOrMRLink('https://gitlab.example.com/g/sub/proj/-/merge_requests/22/diffs')
    ).toEqual({
      slug: { host: 'gitlab.example.com', path: 'g/sub/proj' },
      type: 'mr',
      number: 22
    })
  })

  it('parses legacy URLs without /-/ for GitLab-only routes and gitlab.com issues', () => {
    expect(
      parseGitLabIssueOrMRLink('https://gitlab.example.com/group/project/merge_requests/22')
    ).toEqual({
      slug: { host: 'gitlab.example.com', path: 'group/project' },
      type: 'mr',
      number: 22
    })
    expect(
      parseGitLabIssueOrMRLink('https://gitlab.example.com/group/sub/project/work_items/5')
    ).toEqual({
      slug: { host: 'gitlab.example.com', path: 'group/sub/project' },
      type: 'issue',
      number: 5
    })
    expect(parseGitLabIssueOrMRLink('https://gitlab.com/group/project/issues/4')).toEqual({
      slug: { host: 'gitlab.com', path: 'group/project' },
      type: 'issue',
      number: 4
    })
  })

  it('requires explicit GitLab context for self-hosted /issues/<iid> URLs without /-/', () => {
    const legacyIssueUrl = 'https://gitlab.example.com/group/project/issues/3'
    const nestedLegacyIssueUrl = 'https://gitlab.example.com/group/sub/project/issues/11'

    expect(parseGitLabIssueOrMRLink(legacyIssueUrl)).toBeNull()
    expect(parseGitLabIssueOrMRLink(nestedLegacyIssueUrl)).toBeNull()

    expect(parseGitLabIssueOrMRLink(legacyIssueUrl, { allowLegacyIssuePath: true })).toEqual({
      slug: { host: 'gitlab.example.com', path: 'group/project' },
      type: 'issue',
      number: 3
    })
    expect(parseGitLabIssueOrMRLink(nestedLegacyIssueUrl, { allowLegacyIssuePath: true })).toEqual({
      slug: { host: 'gitlab.example.com', path: 'group/sub/project' },
      type: 'issue',
      number: 11
    })
  })

  it('rejects non-GitLab public hosts and malformed single-segment paths', () => {
    expect(
      parseGitLabIssueOrMRLink('https://github.com/owner/repo/issues/3', {
        allowLegacyIssuePath: true
      })
    ).toBeNull()
    expect(
      parseGitLabIssueOrMRLink('https://codeberg.org/owner/repo/issues/3', {
        allowLegacyIssuePath: true
      })
    ).toBeNull()
    expect(
      parseGitLabIssueOrMRLink('https://linear.app/acme/issue/STA-1', {
        allowLegacyIssuePath: true
      })
    ).toBeNull()
    expect(parseGitLabIssueOrMRLink('https://github.com/owner/repo/-/merge_requests/3')).toBeNull()
    expect(parseGitLabIssueOrMRLink('https://gitlab.example.com/group/-/issues/3')).toBeNull()
    expect(
      parseGitLabIssueOrMRLink('https://gitlab.example.com/group/issues/3', {
        allowLegacyIssuePath: true
      })
    ).toBeNull()
  })
})

describe('parseGitLabIssueOrMRNumber', () => {
  it('parses numeric references and GitLab URLs with or without /-/', () => {
    expect(parseGitLabIssueOrMRNumber('#3')).toBe(3)
    expect(parseGitLabIssueOrMRNumber('!22')).toBe(22)
    expect(parseGitLabIssueOrMRNumber('https://gitlab.example.com/g/p/merge_requests/22')).toBe(22)
    expect(parseGitLabIssueOrMRNumber('https://gitlab.example.com/g/p/issues/3')).toBeNull()
    expect(
      parseGitLabIssueOrMRNumber('https://gitlab.example.com/g/p/issues/3', {
        allowLegacyIssuePath: true
      })
    ).toBe(3)
    expect(parseGitLabIssueOrMRNumber('0')).toBeNull()
  })
})
