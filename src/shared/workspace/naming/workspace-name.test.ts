import { expect, it } from 'vitest'
import { getWorkspaceIntentName } from './workspace-name'

it('keeps a Type::member title whole when naming a workspace from an issue', () => {
  // Why: the "Bug:" prefix strip ate everything up to the first colon of `::`, so opposite issues got the same name.
  const name = (title: string) =>
    getWorkspaceIntentName({ workItem: { type: 'issue', number: 42, title } })?.seedName
  expect(name('Disable Cache::flush()')).toBe('issue-42-disable-cache-flush')
  expect(name('Bug: Fix login')).toBe('issue-42-fix-login')
})
