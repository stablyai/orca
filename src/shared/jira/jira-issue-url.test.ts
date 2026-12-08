import { describe, expect, it } from 'vitest'
import type { JiraSite } from './jira-types'
import { getMatchingJiraSites, parseJiraIssueUrl } from './jira-issue-url'

function matchingSiteCount(issueUrl: string, siteUrl: string): number {
  const parsed = parseJiraIssueUrl(issueUrl)
  const site: JiraSite = { id: 's', siteUrl, email: '', displayName: '', accountId: '' }
  return parsed ? getMatchingJiraSites(parsed, [site]).length : 0
}

describe('parseJiraIssueUrl', () => {
  it('reads an issue link that ends in a slash', () => {
    expect(parseJiraIssueUrl('https://acme.atlassian.net/browse/ENG-42/')).toEqual({
      issueKey: 'ENG-42',
      origin: 'https://acme.atlassian.net',
      sitePath: ''
    })
  })

  it('matches a Cloud /jira/browse link to the connected Cloud site', () => {
    expect(
      matchingSiteCount(
        'https://acme.atlassian.net/jira/browse/ENG-42',
        'https://acme.atlassian.net'
      )
    ).toBe(1)
  })

  it('keeps a Server/DC /jira context path', () => {
    const issueUrl = 'https://jira.example.com/jira/browse/ENG-1'
    expect(matchingSiteCount(issueUrl, 'https://jira.example.com/jira')).toBe(1)
    expect(matchingSiteCount(issueUrl, 'https://jira.example.com')).toBe(0)
  })

  it('treats a Cloud origin and its /jira path as the same site', () => {
    expect(
      matchingSiteCount(
        'https://acme.atlassian.net/browse/ENG-42',
        'https://acme.atlassian.net/jira'
      )
    ).toBe(1)
    expect(
      matchingSiteCount(
        'https://Acme.Atlassian.net/JIRA/browse/eng-42',
        'https://acme.atlassian.net'
      )
    ).toBe(1)
    expect(
      matchingSiteCount('https://acme.jira.com/jira/browse/ENG-42/', 'https://acme.jira.com')
    ).toBe(1)
  })

  const cloud = 'https://acme.atlassian.net'
  it.each([
    [`${cloud}/jira/software/c/projects/ENG/boards/1?selectedIssue=ENG-42`, 'ENG-42', cloud, ''],
    [`${cloud}/jira/software/projects/ENG/boards/1?selectedIssue=eng-42`, 'ENG-42', cloud, ''],
    [`${cloud}/jira/software/c/projects/ENG/issues/ENG-42`, 'ENG-42', cloud, ''],
    [`${cloud}/jira/software/c/projects/ENG/issues/ENG-42//`, 'ENG-42', cloud, ''],
    [`${cloud}/browse/ENG-42//`, 'ENG-42', cloud, ''],
    [`${cloud}/jira/your-work?selectedIssue=ENG-42`, 'ENG-42', cloud, ''],
    [
      'https://jira.example.com/jira/secure/RapidBoard.jspa?rapidView=3&selectedIssue=ENG-7',
      'ENG-7',
      'https://jira.example.com',
      '/jira'
    ],
    [
      'https://jira.example.com/secure/RapidBoard.jspa?rapidView=3&selectedIssue=ENG-7',
      'ENG-7',
      'https://jira.example.com',
      ''
    ],
    [
      'https://jira.example.com/jira/projects/ENG/issues/ENG-7',
      'ENG-7',
      'https://jira.example.com',
      '/jira'
    ],
    [`${cloud}/browse/ENG-42?selectedIssue=ENG-1`, 'ENG-42', cloud, '']
  ])('reads the issue from the board or issue view link %s', (url, issueKey, origin, sitePath) => {
    expect(parseJiraIssueUrl(url)).toEqual({ issueKey, origin, sitePath })
  })

  it.each([
    `${cloud}/jira/software/c/projects/ENG/boards/1`,
    `${cloud}/jira/software/c/projects/ENG/boards/1?selectedIssue=`,
    `${cloud}/jira/software/c/projects/ENG/boards/1?selectedIssue=garbage`,
    `${cloud}/jira/software/c/projects/ENG/boards/1?selectedIssue=ENG-`,
    `${cloud}/jira/software/c/projects/ENG/issues/garbage`,
    `${cloud}/jira/software/c/projects/ENG/issues`,
    `${cloud}/jira/software/c/projects/ENG/issues/ENG-42/extra`,
    'https://github.com/acme/app/pull/1?selectedIssue=ENG-42',
    'https://example.com/docs?selectedIssue=ENG-42',
    'ftp://acme.atlassian.net/jira/software/c/projects/ENG/boards/1?selectedIssue=ENG-42'
  ])('ignores %s', (url) => {
    expect(parseJiraIssueUrl(url)).toBeNull()
  })

  it('matches a board link to the connected Cloud site', () => {
    expect(
      matchingSiteCount(
        'https://acme.atlassian.net/jira/software/c/projects/ENG/boards/1?selectedIssue=ENG-42',
        'https://acme.atlassian.net'
      )
    ).toBe(1)
  })
})
