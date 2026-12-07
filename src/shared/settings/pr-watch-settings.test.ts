import { describe, expect, it } from 'vitest'
import {
  applyPrWatchSettingsUpdate,
  buildPrWatchSettingsPatch,
  DEFAULT_PR_WATCH_EVENTS,
  defaultPrWatchSettings,
  isPrWatchEventEnabled,
  isPrWatchWakeEnabled,
  normalizePrWatchSettings,
  shouldShowPrWatchUpgradeTip
} from './pr-watch-settings'
import { nativeChatShowsCiResultLines } from '../native-chat/settings/native-chat-appearance-settings'
import { SettingsUpdate } from '../rpc-contract/client-ui/client-settings-params'
import { buildRuntimeClientSettingsPatch } from '../../main/runtime/client/settings/runtime-client-settings-shape'

describe('pr-watch-settings', () => {
  it('defaults to wake mode with reviewBotComments off and all other events on', () => {
    const def = defaultPrWatchSettings()
    expect(def).toEqual({
      mode: 'wake',
      events: {
        ciFailed: true,
        ciPassed: true,
        conflicts: true,
        humanComments: true,
        reviewBotComments: false,
        mergedOrClosed: true
      }
    })
    expect(isPrWatchWakeEnabled({ prWatch: def })).toBe(true)
    expect(shouldShowPrWatchUpgradeTip({ prWatch: def })).toBe(false)
    expect(nativeChatShowsCiResultLines({ prWatch: def })).toBe(true)
  })

  it('upgrades prior-Hide users (nativeChatCiResultLines=false) with wake mode ON and one-time tip', () => {
    const migrated = normalizePrWatchSettings(undefined, false)
    expect(migrated).toEqual({
      mode: 'wake',
      events: DEFAULT_PR_WATCH_EVENTS,
      migratedFromLegacyHide: true
    })
    expect(shouldShowPrWatchUpgradeTip({ prWatch: migrated })).toBe(true)
    expect(
      nativeChatShowsCiResultLines({ prWatch: migrated, nativeChatCiResultLines: false })
    ).toBe(true)

    // Unrelated updates or reload keep migratedFromLegacyHide until dismissed or mode changes.
    const reloaded = normalizePrWatchSettings(migrated, false)
    expect(shouldShowPrWatchUpgradeTip({ prWatch: reloaded })).toBe(true)

    const dismissed = buildPrWatchSettingsPatch(reloaded, { upgradeTipDismissed: true })
    expect(dismissed.prWatch).toEqual({
      mode: 'wake',
      events: DEFAULT_PR_WATCH_EVENTS,
      migratedFromLegacyHide: true,
      upgradeTipDismissed: true
    })
    expect(dismissed.nativeChatCiResultLines).toBe(true)
    expect(shouldShowPrWatchUpgradeTip(dismissed)).toBe(false)

    // Fresh users who never hid passive lines get no upgrade tip.
    expect(normalizePrWatchSettings(undefined, true)).toEqual(defaultPrWatchSettings())
    expect(normalizePrWatchSettings(undefined, undefined)).toEqual(defaultPrWatchSettings())
  })

  it('auto-dismisses the upgrade tip on leaving wake mode and syncs nativeChatCiResultLines', () => {
    const migrated = normalizePrWatchSettings(undefined, false)
    const stopped = buildPrWatchSettingsPatch(migrated, { mode: 'show' })
    expect(stopped.prWatch.mode).toBe('show')
    expect(stopped.prWatch.upgradeTipDismissed).toBe(true)
    expect(stopped.nativeChatCiResultLines).toBe(true)
    expect(nativeChatShowsCiResultLines(stopped)).toBe(true)
    expect(isPrWatchWakeEnabled(stopped)).toBe(false)

    // Re-enabling wake later must not resurface the one-time tip.
    const reEnabled = buildPrWatchSettingsPatch(stopped.prWatch, { mode: 'wake' })
    expect(reEnabled.prWatch.upgradeTipDismissed).toBe(true)
    expect(shouldShowPrWatchUpgradeTip(reEnabled)).toBe(false)

    const turnedOff = buildPrWatchSettingsPatch(migrated, { mode: 'off' })
    expect(turnedOff.prWatch.mode).toBe('off')
    expect(turnedOff.nativeChatCiResultLines).toBe(false)
    expect(nativeChatShowsCiResultLines(turnedOff)).toBe(false)
  })

  it('merges partial event updates and preserves internal pr_pushed/pr_ready guards', () => {
    const base = defaultPrWatchSettings()
    const updated = normalizePrWatchSettings(
      { events: { reviewBotComments: true, ciPassed: false, conflicts: false } },
      undefined,
      base
    )
    expect(updated.events).toEqual({
      ciFailed: true,
      ciPassed: false,
      conflicts: false,
      humanComments: true,
      reviewBotComments: true,
      mergedOrClosed: true
    })
    expect(isPrWatchEventEnabled(updated, 'ci_passed')).toBe(false)
    expect(isPrWatchEventEnabled(updated, 'pr_conflicted')).toBe(false)
    expect(isPrWatchEventEnabled(updated, 'ci_failed')).toBe(true)
    expect(isPrWatchEventEnabled(updated, 'pr_pushed')).toBe(true)
    expect(isPrWatchEventEnabled(updated, 'pr_ready')).toBe(true)
  })

  it('reconciles legacy nativeChatCiResultLines writes without clobbering show mode', () => {
    const wake = defaultPrWatchSettings()
    const offFromLegacy = applyPrWatchSettingsUpdate(
      { nativeChatCiResultLines: false },
      { prWatch: wake, nativeChatCiResultLines: true }
    )
    expect(offFromLegacy.prWatch?.mode).toBe('off')
    expect(offFromLegacy.prWatch?.upgradeTipDismissed).toBe(true)

    const show = { ...wake, mode: 'show' as const }
    expect(
      applyPrWatchSettingsUpdate(
        { nativeChatCiResultLines: true },
        { prWatch: show, nativeChatCiResultLines: true }
      )
    ).toEqual({})

    const wakeFromOff = applyPrWatchSettingsUpdate(
      { nativeChatCiResultLines: true },
      { prWatch: offFromLegacy.prWatch, nativeChatCiResultLines: false }
    )
    expect(wakeFromOff.prWatch?.mode).toBe('wake')
  })

  it('accepts partial prWatch updates through SettingsUpdate RPC and runtime client patch', () => {
    const parsed = SettingsUpdate.parse({ prWatch: { mode: 'show', events: { ciFailed: false } } })
    expect(parsed.prWatch).toEqual({ mode: 'show', events: { ciFailed: false } })
    const patched = buildRuntimeClientSettingsPatch(
      { prWatch: defaultPrWatchSettings(), nativeChatCiResultLines: true },
      parsed,
      'darwin'
    )
    expect(patched.prWatch?.mode).toBe('show')
    expect(patched.prWatch?.events.ciFailed).toBe(false)
    expect(patched.prWatch?.events.humanComments).toBe(true)
    expect(patched.nativeChatCiResultLines).toBe(true)
  })
})
