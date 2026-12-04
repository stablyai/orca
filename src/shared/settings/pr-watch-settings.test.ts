import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PR_WATCH_EVENTS,
  isPrWatchEventEnabled,
  normalizePrWatchSettings
} from './pr-watch-settings'

describe('pr-watch-settings', () => {
  it('upgrades users who previously clicked Hide with wake ON and migratedFromLegacyHide=true', () => {
    const upgraded = normalizePrWatchSettings(undefined, false)
    expect(upgraded).toEqual({
      mode: 'wake',
      events: {
        ciFailed: true,
        ciPassed: true,
        conflicts: true,
        humanComments: true,
        reviewBotComments: false,
        mergedOrClosed: true
      },
      migratedFromLegacyHide: true
    })

    // Fresh installs or users who had not hidden PR cards do not get the legacy-Hide tip flag.
    expect(normalizePrWatchSettings(undefined, true)).toEqual({
      mode: 'wake',
      events: DEFAULT_PR_WATCH_EVENTS
    })
  })

  it('preserves explicit mode/toggles and tip dismissal across partial updates and reloads', () => {
    const migrated = normalizePrWatchSettings(undefined, false)
    const turnedOff = normalizePrWatchSettings(
      { mode: 'off', upgradeTipDismissed: true },
      false,
      migrated
    )
    expect(turnedOff).toEqual({
      mode: 'off',
      events: DEFAULT_PR_WATCH_EVENTS,
      migratedFromLegacyHide: true,
      upgradeTipDismissed: true
    })

    const toggled = normalizePrWatchSettings(
      { events: { reviewBotComments: true, ciPassed: false } },
      false,
      turnedOff
    )
    expect(toggled.mode).toBe('off')
    expect(toggled.events.reviewBotComments).toBe(true)
    expect(toggled.events.ciPassed).toBe(false)
    expect(toggled.events.ciFailed).toBe(true)
    expect(toggled.upgradeTipDismissed).toBe(true)

    expect(isPrWatchEventEnabled(toggled, 'ci_passed')).toBe(false)
    expect(isPrWatchEventEnabled(toggled, 'ci_failed')).toBe(true)
    expect(isPrWatchEventEnabled(toggled, 'pr_pushed')).toBe(true)
    expect(isPrWatchEventEnabled(toggled, 'pr_ready')).toBe(true)
  })
})
