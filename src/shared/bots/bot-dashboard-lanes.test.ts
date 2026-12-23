import { describe, expect, it } from 'vitest'
import { botDashboardLane } from './bot-dashboard-lanes'

const quiet = { ownerAsked: false, status: 'done', paused: false, down: false } as const

describe('botDashboardLane', () => {
  it('leaves Needs you once the owner answered, however the turn then ends', () => {
    expect(botDashboardLane({ ...quiet, status: 'permission' })).toBe('needsYou')
    expect(botDashboardLane({ ...quiet, status: 'working' })).toBe('working')
    // An end Orca can't confirm, or a failed turn, is news on the card, not a wait on the owner.
    for (const status of ['unconfirmed', 'failed', 'interrupted', 'done', 'active'] as const) {
      expect(botDashboardLane({ ...quiet, status })).toBe('waiting')
    }
  })

  it('keeps an open Needs you item or paired-server ask in Needs you, but not on a paused or unreachable bot', () => {
    expect(botDashboardLane({ ...quiet, ownerAsked: true })).toBe('needsYou')
    expect(botDashboardLane({ ...quiet, ownerAsked: true, paused: true })).toBe('waiting')
    expect(botDashboardLane({ ...quiet, status: 'permission', down: true })).toBe('waiting')
  })
})
