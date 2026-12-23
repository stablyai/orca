import { describe, expect, it } from 'vitest'
import {
  getLinkedWorkItemSuggestedName,
  getLinkedWorkItemWorkspaceName,
  getWorkspaceIntentName,
  slugifyForWorkspaceName
} from './workspace-name'

function nameFor(number: number, title: string): string | undefined {
  return getWorkspaceIntentName({ workItem: { type: 'issue', number, title } })?.seedName
}

describe('getWorkspaceIntentName work item titles', () => {
  it('keeps the subject when a URL comes early in the title', () => {
    expect(nameFor(42, 'Fix redirect to https://example.com/login')).toBe('issue-42-fix-redirect')
    expect(nameFor(42, 'Broken link HTTPS://example.org/help')).toBe('issue-42-broken-link')
    expect(nameFor(42, 'Docs https://example.com: fix typo')).toBe('issue-42-docs-fix-typo')
  })

  it('keeps a ratio or clock time instead of reading it as a label', () => {
    // Why: a ratio or clock time is not a "Bug:" label; dropping it named 16:9 and 21:9 issues issue-42-9.
    expect(nameFor(42, 'Export 16:9')).toBe('issue-42-export-16-9')
    expect(nameFor(42, 'Reminder at 09:30')).toBe('issue-42-reminder-at-09')
    expect(nameFor(42, 'Bug: Export 16:9')).toBe('issue-42-export-16-9')
  })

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
    expect(nameFor(18, 'Fix crash (18)')).toBe('issue-18-fix-crash')
  })

  it('keeps references to other numbers', () => {
    expect(nameFor(18, 'Issue 180 crash')).toBe('issue-18-issue-180-crash')
    expect(nameFor(18, 'Upgrade to Python 3.18')).toBe('issue-18-upgrade-python-3.18')
    expect(nameFor(18, 'Support Node.js (22)')).toBe('issue-18-support-node.js-22')
  })

  it('drops the Linear key wherever it appears in the title', () => {
    const name = getWorkspaceIntentName({
      workItem: { type: 'issue', number: 18, title: 'Fix crash ENG-18', linearIdentifier: 'ENG-18' }
    })
    expect(name?.seedName).toBe('eng-18-fix-crash')
  })
})

describe('getLinkedWorkItemWorkspaceName', () => {
  it.each(['#123 Fix login', 'Fix #123 login', 'Fix (#123) login', 'Fix login #123'])(
    'removes the linked issue reference from %s',
    (title) => {
      const item = { type: 'issue', number: 123, title } as const
      expect(getLinkedWorkItemWorkspaceName(item)).toEqual({
        displayName: 'Fix login',
        seedName: 'fix-login'
      })
      expect(getLinkedWorkItemSuggestedName(item)).toBe('fix-login')
    }
  )

  it.each([
    [12, 'Upgrade C#12 analyzer', 'Upgrade C#12 analyzer'],
    [123, 'owner/repo#123 x', 'owner/repo#123 x'],
    [12, 'Café#12 x', 'Café#12 x'],
    [123, 'Revert #4500', 'Revert #4500'],
    [123, '#123 Revert #4500', 'Revert #4500'],
    [123, 'Fix login crash (#123)', 'Fix login crash'],
    [123, 'Support Node.js (22)', 'Support Node.js (22)'],
    [123, 'Fix login crash (123)', 'Fix login crash']
  ])('#%i %s -> %s', (number, title, displayName) => {
    expect(getLinkedWorkItemWorkspaceName({ type: 'issue', number, title }).displayName).toBe(
      displayName
    )
  })

  it('falls back to the item identity when the title slug has no letters', () => {
    expect(getLinkedWorkItemWorkspaceName({ type: 'pr', number: 11729, title: '测试' })).toEqual({
      displayName: '测试',
      seedName: 'pr-11729'
    })
    expect(
      getLinkedWorkItemWorkspaceName({ type: 'issue', number: 18, title: 'Исправить баг' })
    ).toEqual({
      displayName: 'Исправить баг',
      seedName: 'issue-18'
    })
    expect(
      getLinkedWorkItemWorkspaceName({ type: 'issue', number: 18, title: '修復 2 個問題' })
    ).toEqual({
      displayName: '修復 2 個問題',
      seedName: 'issue-18'
    })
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
