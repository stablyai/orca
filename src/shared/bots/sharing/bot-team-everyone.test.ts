import { expect, it } from 'vitest'
import { teamAccessNow, teamGivesAsMuch } from './bot-team-everyone'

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
  expect(now('team-1-ben', true)).toBeNull()
})

it('keeps an admin by hand removable unless the team really gives them as much', () => {
  const hidden = (leftOut: number | null, accepted = true, shareId = 'ben') =>
    teamGivesAsMuch({ roles, leftOut }, { shareId, accepted })
  expect(hidden(0)).toBe(true)
  // No room on the team, not known, not answered or declined, a Member, an outsider.
  expect([
    hidden(1),
    hidden(null),
    hidden(0, false),
    hidden(0, true, 'lea'),
    hidden(0, true, 'kim')
  ]).toEqual([false, false, false, false, false])
})
