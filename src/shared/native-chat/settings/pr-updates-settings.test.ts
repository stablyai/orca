import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PR_UPDATES_EVENTS,
  normalizePrUpdatesSettings,
  prUpdatesShowsLines,
  prUpdatesWakesAgents,
  resolvePrUpdatesEvents,
  resolvePrUpdatesMode
} from './pr-updates-settings'

describe('pr-updates-settings', () => {
  it('defaults wake ON even when a user previously hid passive CI lines, while keeping lines hidden until mode changes', () => {
    const priorHide = { nativeChatCiResultLines: false }
    expect(resolvePrUpdatesMode(priorHide)).toBe('wake')
    expect(prUpdatesWakesAgents(priorHide)).toBe(true)
    expect(prUpdatesShowsLines(priorHide)).toBe(false)

    const dismissed = {
      nativeChatCiResultLines: false,
      nativeChatPrUpdates: { wakeTipDismissed: true }
    }
    expect(prUpdatesWakesAgents(dismissed)).toBe(true)
    expect(normalizePrUpdatesSettings(dismissed.nativeChatPrUpdates)).toEqual({
      wakeTipDismissed: true
    })

    const turnedOff = {
      nativeChatCiResultLines: false,
      nativeChatPrUpdates: { mode: 'show' as const }
    }
    expect(prUpdatesWakesAgents(turnedOff)).toBe(false)
    expect(prUpdatesShowsLines(turnedOff)).toBe(true)
  })

  it('resolves explicit modes, per-event defaults, and rejects malformed values', () => {
    expect(resolvePrUpdatesEvents(undefined)).toEqual(DEFAULT_PR_UPDATES_EVENTS)
    expect(resolvePrUpdatesEvents(undefined).reviewBots).toBe(false)
    expect(
      resolvePrUpdatesEvents({ nativeChatPrUpdates: { events: { reviewBots: true } } }).reviewBots
    ).toBe(true)
    expect(prUpdatesShowsLines({ nativeChatPrUpdates: { mode: 'off' } })).toBe(false)
    expect(prUpdatesWakesAgents({ nativeChatPrUpdates: { mode: 'off' } })).toBe(false)
    expect(
      normalizePrUpdatesSettings({ mode: 'bogus', events: { ciFailed: 'yes' } })
    ).toBeUndefined()
  })
})
