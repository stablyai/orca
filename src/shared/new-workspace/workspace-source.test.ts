import { describe, expect, it } from 'vitest'
import { getWorkspaceSourceProvider, isGitLabIssueUrl } from './workspace-source'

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

describe('isGitLabIssueUrl', () => {
  it('recognizes only canonical GitLab issue URLs', () => {
    for (const url of [
      'https://gitlab.com/group/project/-/issues/42',
      'https://gitlab.com/group/project/-/work_items/42'
    ]) {
      expect(isGitLabIssueUrl(url)).toBe(true)
    }

    // Each of these matched the old path regex but is not a GitLab issue URL.
    for (const url of [
      'https://gitlab.com/group/project/-/issues/',
      'https://gitlab.com/group/project/-/issues/0',
      'https://gitlab.com/user/-/issues/42',
      'file:///group/project/-/issues/42',
      'ftp://gitlab.com/group/project/-/issues/42',
      'not a url but /-/issues/ inside'
    ]) {
      expect(isGitLabIssueUrl(url)).toBe(false)
    }

    // Merge requests stay out; every caller already handles type 'mr' itself.
    expect(isGitLabIssueUrl('https://gitlab.com/group/project/-/merge_requests/42')).toBe(false)
  })
})
