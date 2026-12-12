import { describe, expect, it } from 'vitest'
import {
  getLinearIssueWorkspaceName,
  getLinkedWorkItemSuggestedName,
  getLinkedWorkItemWorkspaceName,
  getWorkspaceIntentName,
  slugifyForWorkspaceName
} from './workspace-name'

function nameFor(number: number, title: string): string | undefined {
  return getWorkspaceIntentName({ workItem: { type: 'issue', number, title } })?.seedName
}

describe('getWorkspaceIntentName work item titles', () => {
  it('keeps title numbers that equal the issue number', () => {
    expect(nameFor(18, 'Node 18.2 support in CI')).toBe('issue-18-node-18.2-support')
  })

  it('drops references to the issue itself', () => {
    expect(nameFor(18, 'Issue 18 fix crash')).toBe('issue-18-fix-crash')
    expect(nameFor(18, 'Fix crash !18')).toBe('issue-18-fix-crash')
    expect(nameFor(18, '18 - Fix crash')).toBe('issue-18-fix-crash')
    expect(nameFor(18, 'issue-18 cleanup')).toBe('issue-18-cleanup')
    expect(nameFor(18, 'Support Issue 18 docs')).toBe('issue-18-support-docs')
    expect(nameFor(18, 'Issue 18')).toBe('issue-18')
  })

  it('keeps references to other numbers', () => {
    expect(nameFor(18, 'Issue 180 crash')).toBe('issue-18-issue-180-crash')
    expect(nameFor(18, 'Upgrade to Python 3.18')).toBe('issue-18-upgrade-python-3.18')
  })

  it('drops the Linear key wherever it appears in the title', () => {
    const name = getWorkspaceIntentName({
      workItem: { type: 'issue', number: 18, title: 'Fix crash ENG-18', linearIdentifier: 'ENG-18' }
    })
    expect(name?.seedName).toBe('eng-18-fix-crash')
  })
})

describe('getLinkedWorkItemWorkspaceName', () => {
  it('strips standalone #number references at the start, middle, or end of titles', () => {
    expect(
      getLinkedWorkItemWorkspaceName({ type: 'issue', number: 123, title: 'Fix #123 login crash' })
    ).toEqual({
      displayName: 'Fix login crash',
      seedName: 'fix-login-crash'
    })
    expect(
      getLinkedWorkItemWorkspaceName({ type: 'issue', number: 123, title: '#123 Fix login crash' })
    ).toEqual({
      displayName: 'Fix login crash',
      seedName: 'fix-login-crash'
    })
    expect(
      getLinkedWorkItemWorkspaceName({ type: 'issue', number: 123, title: 'Fix login crash #123' })
    ).toEqual({
      displayName: 'Fix login crash',
      seedName: 'fix-login-crash'
    })
    expect(
      getLinkedWorkItemWorkspaceName({
        type: 'issue',
        number: 123,
        title: 'Fix (#123) login crash'
      })
    ).toEqual({
      displayName: 'Fix login crash',
      seedName: 'fix-login-crash'
    })
  })

  it('preserves word-attached #number tokens such as C#12', () => {
    expect(
      getLinkedWorkItemWorkspaceName({
        type: 'issue',
        number: 12,
        title: 'Upgrade C#12 analyzer'
      })
    ).toEqual({
      displayName: 'Upgrade C#12 analyzer',
      seedName: 'upgrade-c-12-analyzer'
    })
  })

  it('strips standalone #number references in suggested and Linear workspace names', () => {
    expect(getLinkedWorkItemSuggestedName({ title: 'Fix #123 login crash' })).toBe(
      'fix-login-crash'
    )
    expect(
      getLinearIssueWorkspaceName({ identifier: 'ENG-42', title: 'Fix #123 login crash' })
    ).toBe('eng-42-fix-login-crash')
  })
})

describe('slugifyForWorkspaceName', () => {
  it.each([
    ['Café fix', 'cafe-fix'],
    ['Cafe\u0301 fix', 'cafe-fix'],
    ['Café’s menu', 'cafes-menu'],
    ['Cafe\u0301’s menu', 'cafes-menu'],
    ['Straße cleanup', 'strasse-cleanup'],
    ['Łódź parser', 'lodz-parser'],
    ['Fix 日本語 bug', 'fix-bug'],
    ['Fix й bug', 'fix-bug'],
    ['Исправить баг', '']
  ])('%s -> %s', (input, slug) => {
    expect(slugifyForWorkspaceName(input)).toBe(slug)
  })
})
