import { describe, expect, it } from 'vitest'
import { getWorkspaceSourceProvider } from './workspace-source'

describe('getWorkspaceSourceProvider', () => {
  it.each([
    'https://acme.jira.com/jira/software/c/projects/ENG/boards/1?selectedIssue=ENG-42',
    'https://jira.internal.example.com/browse/MY_PROJ-42',
    'https://jira.internal.example.com/issues/ENG-42'
  ])('classifies Jira URL %s as jira without provider metadata', (url) => {
    expect(getWorkspaceSourceProvider({ type: 'issue', number: 0, title: 'Fix login', url })).toBe(
      'jira'
    )
  })
})
