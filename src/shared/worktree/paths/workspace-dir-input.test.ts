import { expect, it } from 'vitest'
import { normalizeWorkspaceDirInput } from './workspace-dir-input'

it('drops a leading space from a relative workspace directory and keeps trailing characters', () => {
  expect(normalizeWorkspaceDirInput(' .orca/worktrees')).toBe('.orca/worktrees')
  expect(normalizeWorkspaceDirInput('  /Users/me/dev')).toBe('/Users/me/dev')
  expect(normalizeWorkspaceDirInput('/tmp/orca ')).toBe('/tmp/orca ')
})
