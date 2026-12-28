import { describe, expect, it } from 'vitest'
import { getLinkedWorkItemWorkspaceName } from './workspace-name'

const seedName = (title: string, number = 81): string =>
  getLinkedWorkItemWorkspaceName({ type: 'issue', number, title, provider: 'github' }).seedName

describe('workspace name from a linked work item', () => {
  it('keeps a lone Latin token tied to the issue identity when the title has another script', () => {
    expect(seedName('Ошибка API при входе', 81)).toBe('issue-81-api')
    expect(seedName('API のエラー', 82)).toBe('issue-82-api')
    expect(seedName('Ошибка входа', 83)).toBe('issue-83')
  })

  it('leaves multi-word and Latin titles unchanged', () => {
    expect(seedName('Add 中文 support', 84)).toBe('add-support')
    expect(seedName('支持 2 users', 85)).toBe('2-users')
    expect(seedName('Fix login redirect', 86)).toBe('fix-login-redirect')
    expect(seedName('[Bug]: 登录失败', 77)).toBe('issue-77-bug')
  })
})
