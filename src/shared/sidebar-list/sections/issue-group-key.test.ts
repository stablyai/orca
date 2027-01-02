import { describe, expect, it } from 'vitest'
import type { Worktree } from '../../worktree/types'
import {
  NO_ISSUE_GROUP_KEY,
  formatIssueGroupLabel,
  getWorktreeIssueGroupInfo
} from './issue-group-key'

function makeWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: 'wt-1',
    repoId: 'repo-1',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedGitLabIssue: null,
    linkedWorkItem: null,
    ...overrides
  } as Worktree
}

describe('formatIssueGroupLabel', () => {
  it('returns the key alone when title is absent', () => {
    expect(formatIssueGroupLabel('MSYP-683')).toBe('MSYP-683')
    expect(formatIssueGroupLabel('MSYP-683', '   ')).toBe('MSYP-683')
  })

  it('strips duplicate leading key prefixes from titles', () => {
    expect(formatIssueGroupLabel('MSYP-683', 'MSYP-683 Integratie Productbeoordeling')).toBe(
      'MSYP-683: Integratie Productbeoordeling'
    )
    expect(formatIssueGroupLabel('MSYP-683', 'msyp-683: Fix timeout')).toBe('MSYP-683: Fix timeout')
  })
})

describe('getWorktreeIssueGroupInfo', () => {
  it('groups Linear, Jira/work-item, GitHub, and GitLab issues', () => {
    expect(getWorktreeIssueGroupInfo(makeWorktree({ linkedLinearIssue: 'ENG-123' }))).toEqual({
      key: 'issue:linear:ENG-123',
      label: 'ENG-123'
    })

    expect(
      getWorktreeIssueGroupInfo(
        makeWorktree({
          linkedWorkItem: {
            provider: 'jira',
            key: 'ORCA-42',
            title: 'ORCA-42 Group by issue'
          } as Worktree['linkedWorkItem']
        })
      )
    ).toEqual({
      key: 'issue:work-item:ORCA-42',
      label: 'ORCA-42: Group by issue'
    })

    expect(getWorktreeIssueGroupInfo(makeWorktree({ linkedIssue: 5199 }))).toEqual({
      key: 'issue:github:5199',
      label: '#5199'
    })

    expect(getWorktreeIssueGroupInfo(makeWorktree({ linkedGitLabIssue: 77 }))).toEqual({
      key: 'issue:gitlab:77',
      label: '#77'
    })
  })

  it('falls back to No issue when no issue is linked', () => {
    expect(getWorktreeIssueGroupInfo(makeWorktree())).toEqual({
      key: NO_ISSUE_GROUP_KEY,
      label: 'No issue'
    })
  })
})
