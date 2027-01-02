import { expect, it } from 'vitest'
import { teamAccessNow } from './bot-team-everyone'

const roles = {
  'team-1-ben': 'admin',
  'team-1-lea': 'member',
  ben: 'admin',
  lea: 'member'
} as const

it('gives full access to nobody the team no longer names', () => {
  const now = (shareId: string, paused = false) => teamAccessNow({ roles, paused }, shareId)
  expect([now('team-1-ben'), now('team-1-lea'), now('lea'), now('kim')]).toEqual([
    'full',
    'member',
    'full',
    'full'
  ])
  expect(now('team-1-kim')).toBeNull()
  expect([now('team-1-ben', true), now('team-1-lea', true)]).toEqual([null, null])
})
