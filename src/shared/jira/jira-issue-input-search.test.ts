import { expect, it } from 'vitest'
import { searchJiraIssuesByInput, searchJiraIssuesByKeyOrText } from './jira-issue-input-search'
import type { JiraIssue } from './jira-types'

it('finds a pasted Jira issue URL by key and keeps it on the same site', async () => {
  const calls: string[] = []
  const issue: JiraIssue = {
    id: '10042',
    key: 'ENG-42',
    title: 'Example issue',
    url: 'https://acme.atlassian.net/browse/ENG-42',
    project: { id: '100', key: 'ENG', name: 'Engineering' },
    issueType: { id: '10001', name: 'Task' },
    status: { id: '1', name: 'To Do', categoryKey: 'new', categoryName: 'To Do' },
    labels: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z'
  }
  const result = await searchJiraIssuesByKeyOrText(
    'https://acme.atlassian.net/browse/ENG-42',
    async (jql) => {
      calls.push(jql)
      return jql === 'key = "ENG-42"'
        ? [issue, { ...issue, url: 'https://other.atlassian.net/browse/ENG-42' }]
        : []
    }
  )

  expect(result).toEqual([issue])
  expect(calls).toEqual(['key = "ENG-42"'])
})

it('finds a Jira URL with query parameters through input search', async () => {
  const calls: string[] = []
  const issue: JiraIssue = {
    id: '10042',
    key: 'ENG-42',
    title: 'Example issue',
    url: 'https://acme.atlassian.net/browse/ENG-42',
    project: { id: '100', key: 'ENG', name: 'Engineering' },
    issueType: { id: '10001', name: 'Task' },
    status: { id: '1', name: 'To Do', categoryKey: 'new', categoryName: 'To Do' },
    labels: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z'
  }
  const result = await searchJiraIssuesByInput(
    'https://acme.atlassian.net/browse/ENG-42?selectedIssue=ENG-42',
    async (jql) => {
      calls.push(jql)
      return jql === 'key = "ENG-42"'
        ? [issue, { ...issue, url: 'https://other.atlassian.net/browse/ENG-42' }]
        : []
    }
  )

  expect(result).toEqual({ issues: [issue], jqlRejection: null })
  expect(calls).toEqual(['key = "ENG-42"'])
})
