import { expect, it } from 'vitest'
import { nextBotGroupItemsScope } from './bot-group-items-scope-choice'

it('keeps the known group scope while offline and allows both scopes online', () => {
  expect(nextBotGroupItemsScope('group', 'all', true)).toBe('all')
  expect(nextBotGroupItemsScope('all', 'group', true)).toBe('group')
  expect(nextBotGroupItemsScope('group', 'group', false)).toBe('group')
  expect(nextBotGroupItemsScope('group', 'all', false)).toBeNull()
})
