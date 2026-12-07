import { describe, expect, it } from 'vitest'
import { getWorkspaceIntentName } from './workspace-name'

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
