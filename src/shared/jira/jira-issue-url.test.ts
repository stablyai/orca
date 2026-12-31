import { describe, expect, it } from 'vitest'
import type { JiraSite } from './jira-types'
import { isResolvedJiraIssueMatch, parseJiraIssueUrl } from './jira-issue-url'

describe('parseJiraIssueUrl', () => {
  const cloud = 'https://acme.atlassian.net'
  it('does not append a second cell to the issue key', () => {
    expect(parseJiraIssueUrl(`${cloud}/browse/ENG-8\t45`)?.issueKey).toBe('ENG-8')
  })

  it('does not treat a row with a second link as one issue link', () => {
    expect(
      parseJiraIssueUrl(`${cloud}/browse/ENG-8\thttps://github.com/acme/app/pull/42`)
    ).toBeNull()
  })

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
    [`${cloud}/browse/ENG-42?selectedIssue=ENG-1`, 'ENG-42', cloud, ''],
    [`${cloud}/issues/ENG-42?filter=10000`, 'ENG-42', cloud, ''],
    [`${cloud}/issues/?filter=10000&selectedIssue=ENG-42`, 'ENG-42', cloud, ''],
    [`${cloud}/jira/issues/ENG-42/`, 'ENG-42', cloud, ''],
    [`${cloud}/issues/ENG-42?selectedIssue=ENG-1`, 'ENG-42', cloud, ''],
    ['https://jira.example.com/jira/issues/ENG-7', 'ENG-7', 'https://jira.example.com', '/jira'],
    [
      'https://jira.example.com/secure/ViewIssue.jspa?key=ENG-7',
      'ENG-7',
      'https://jira.example.com',
      ''
    ],
    [
      'https://jira.example.com/jira/secure/ViewIssue.jspa?key=eng-7&foo=1',
      'ENG-7',
      'https://jira.example.com',
      '/jira'
    ],
    [
      'https://jira.example.com/jira/issues?jql=x&selectedIssue=ENG-7',
      'ENG-7',
      'https://jira.example.com',
      '/jira'
    ],
    [
      'https://jira.example.com/issues/secure/RapidBoard.jspa?selectedIssue=ENG-7',
      'ENG-7',
      'https://jira.example.com',
      '/issues'
    ],
    [
      'https://jira.example.com/issues/issues/ENG-7',
      'ENG-7',
      'https://jira.example.com',
      '/issues'
    ],
    [`${cloud}/jira/issues/10000?selectedIssue=ENG-42`, 'ENG-42', cloud, ''],
    [`${cloud}/jira/servicedesk/projects/SD/queues/custom/1/SD-123`, 'SD-123', cloud, ''],
    [
      'https://jira.example.com/projects/SD/queues/custom/12/SD-123',
      'SD-123',
      'https://jira.example.com',
      ''
    ],
    [
      'https://jira.example.com/jira/projects/SD/queues/custom/12/sd-123/',
      'SD-123',
      'https://jira.example.com',
      '/jira'
    ],
    [`${cloud}/servicedesk/customer/portal/10/HELPDESK-1`, 'HELPDESK-1', cloud, ''],
    [
      'https://jira.example.com/jira/servicedesk/customer/portal/2/SD-7/',
      'SD-7',
      'https://jira.example.com',
      '/jira'
    ],
    [`${cloud}/jira/servicedesk/projects/SD/queues/issue/SD-123`, 'SD-123', cloud, ''],
    [
      'https://jira.example.com/projects/SD/queues/issue/SD-123',
      'SD-123',
      'https://jira.example.com',
      ''
    ]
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
    `${cloud}/issues/?filter=10000`,
    `${cloud}/jira/servicedesk/projects/SD/queues/custom/1`,
    'https://jira.example.com/secure/ViewIssue.jspa',
    'https://jira.example.com/secure/ViewIssue.jspa?key=garbage',
    `${cloud}/jira/servicedesk/projects/SD/queues/custom/1/SD-123/extra`,
    `${cloud}/jira/servicedesk/projects/SD/queues/custom/SD-123`,
    `${cloud}/servicedesk/customer/portal/10`,
    `${cloud}/servicedesk/customer/portal/10/HELPDESK-1/extra`,
    `${cloud}/servicedesk/customer/portal/help/HELPDESK-1`,
    `${cloud}/issues/garbage?selectedIssue=ENG-42`,
    `${cloud}/issues/ENG-42/extra`,
    'https://example.com/issues/week-12',
    'https://example.com/blog/issues/release-2',
    'https://github.com/acme/app/issues/123',
    'https://github.com/acme/app/tree/main/docs/issues/ENG-42',
    'https://gitlab.example.com/g/p/-/tree/main/issues/ENG-42',
    'https://gitlab.example.com/g/p/-/issues?selectedIssue=ENG-1',
    'https://github.com/acme/app/pull/1?selectedIssue=ENG-42',
    'https://example.com/docs?selectedIssue=ENG-42',
    'ftp://acme.atlassian.net/jira/software/c/projects/ENG/boards/1?selectedIssue=ENG-42'
  ])('ignores %s', (url) => {
    expect(parseJiraIssueUrl(url)).toBeNull()
  })
})

describe('isResolvedJiraIssueMatch', () => {
  it('accepts the canonical key of a moved issue only on the connected site', () => {
    const siteUrl = 'https://acme.atlassian.net'
    const site: JiraSite = { id: 's', siteUrl, email: '', displayName: '', accountId: '' }
    const issue = { siteId: 's', key: 'NEW-456', url: `${siteUrl}/browse/NEW-456` }

    expect(isResolvedJiraIssueMatch(site, issue)).toBe(true)
    expect(isResolvedJiraIssueMatch(site, { ...issue, key: 'OLD-123' })).toBe(false)
    expect(isResolvedJiraIssueMatch(site, { ...issue, siteId: 'other' })).toBe(false)
    expect(
      isResolvedJiraIssueMatch(site, {
        ...issue,
        url: 'https://other.atlassian.net/browse/NEW-456'
      })
    ).toBe(false)
  })
})
