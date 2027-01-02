import { describe, expect, it } from 'vitest'
import {
  buildGitHubWorkspaceSource,
  buildGitLabWorkspaceSource,
  buildJiraWorkspaceSource,
  buildLinearWorkspaceSource,
  getWorkspaceSourceRepoChangePlan,
  shouldPreserveWorkspaceSourceOnRepoChange
} from './workspace-source'

describe('shouldPreserveWorkspaceSourceOnRepoChange', () => {
  it('preserves GitHub issues across project changes', () => {
    const issue = buildGitHubWorkspaceSource({
      type: 'issue',
      number: 103598,
      title: 'Default project for workspaces started from GitHub tasks',
      url: 'https://github.com/stablyai/orca/issues/103598',
      repoId: 'repo-orca'
    })

    expect(shouldPreserveWorkspaceSourceOnRepoChange(issue)).toBe(true)
    expect(getWorkspaceSourceRepoChangePlan(issue)).toEqual({
      preserveLinkedWorkItem: true,
      preserveLinkedIssueNumber: true,
      clearAutoFilledText: false
    })
  })

  it('does not preserve GitHub pull requests across project changes', () => {
    const pr = buildGitHubWorkspaceSource({
      type: 'pr',
      number: 42,
      title: 'Refactor composer',
      url: 'https://github.com/stablyai/orca/pull/42',
      repoId: 'repo-orca'
    })

    expect(shouldPreserveWorkspaceSourceOnRepoChange(pr)).toBe(false)
    expect(getWorkspaceSourceRepoChangePlan(pr)).toEqual({
      preserveLinkedWorkItem: false,
      preserveLinkedIssueNumber: false,
      clearAutoFilledText: true
    })
  })

  it('does not preserve a GitHub item whose URL points to a pull request even if tagged as an issue', () => {
    const mistaggedPr = buildGitHubWorkspaceSource({
      type: 'issue',
      number: 42,
      title: 'Mistagged PR',
      url: 'https://github.com/stablyai/orca/pull/42',
      repoId: 'repo-orca'
    })

    expect(shouldPreserveWorkspaceSourceOnRepoChange(mistaggedPr)).toBe(false)
    expect(getWorkspaceSourceRepoChangePlan(mistaggedPr)).toEqual({
      preserveLinkedWorkItem: false,
      preserveLinkedIssueNumber: false,
      clearAutoFilledText: true
    })
  })

  it('keeps Linear and Jira preservation without preserving GitHub linkedIssue number', () => {
    const linear = buildLinearWorkspaceSource({
      identifier: 'ENG-123',
      title: 'Add setting',
      url: 'https://linear.app/acme/issue/ENG-123/add-setting'
    })
    const jira = buildJiraWorkspaceSource({
      key: 'PROJ-7',
      title: 'Track task',
      url: 'https://acme.atlassian.net/browse/PROJ-7'
    })

    expect(shouldPreserveWorkspaceSourceOnRepoChange(linear)).toBe(true)
    expect(getWorkspaceSourceRepoChangePlan(linear)).toEqual({
      preserveLinkedWorkItem: true,
      preserveLinkedIssueNumber: false,
      clearAutoFilledText: false
    })
    expect(shouldPreserveWorkspaceSourceOnRepoChange(jira)).toBe(true)
    expect(getWorkspaceSourceRepoChangePlan(jira)).toEqual({
      preserveLinkedWorkItem: true,
      preserveLinkedIssueNumber: false,
      clearAutoFilledText: false
    })
  })

  it('does not preserve null or GitLab work items', () => {
    const gitlabIssue = buildGitLabWorkspaceSource({
      type: 'issue',
      number: 9,
      title: 'GitLab issue',
      url: 'https://gitlab.com/acme/app/-/issues/9',
      repoId: 'repo-gl'
    })

    expect(shouldPreserveWorkspaceSourceOnRepoChange(null)).toBe(false)
    expect(shouldPreserveWorkspaceSourceOnRepoChange(gitlabIssue)).toBe(false)
    expect(getWorkspaceSourceRepoChangePlan(null)).toEqual({
      preserveLinkedWorkItem: false,
      preserveLinkedIssueNumber: false,
      clearAutoFilledText: true
    })
  })
})
