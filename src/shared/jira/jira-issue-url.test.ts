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
})
