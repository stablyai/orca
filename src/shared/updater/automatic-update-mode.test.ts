import { describe, expect, it } from 'vitest'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  nextAutoUpdateCheckDelayMs,
  normalizeAutomaticUpdateMode,
  resolveAutomaticUpdateMode
} from './automatic-update-mode'

describe('automatic-update-mode', () => {
  it('defaults unset desktop settings to auto while preserving explicit off, notify, and legacy false', () => {
    expect(normalizeAutomaticUpdateMode(undefined)).toBe('auto')
    expect(normalizeAutomaticUpdateMode(undefined, undefined)).toBe('auto')
    expect(normalizeAutomaticUpdateMode(undefined, true)).toBe('auto')
    expect(normalizeAutomaticUpdateMode(undefined, false)).toBe('notify')
    expect(normalizeAutomaticUpdateMode('off')).toBe('off')
    expect(normalizeAutomaticUpdateMode('off', false)).toBe('off')
    expect(normalizeAutomaticUpdateMode('notify')).toBe('notify')
    expect(normalizeAutomaticUpdateMode('notify', false)).toBe('notify')
    expect(normalizeAutomaticUpdateMode('auto')).toBe('auto')
    expect(normalizeAutomaticUpdateMode('auto', true)).toBe('auto')
    expect(normalizeAutomaticUpdateMode('auto', false)).toBe('notify')
    expect(resolveAutomaticUpdateMode(undefined)).toBe('auto')
    expect(resolveAutomaticUpdateMode({})).toBe('auto')
    expect(resolveAutomaticUpdateMode({ automaticUpdateMode: 'off' })).toBe('off')
    expect(resolveAutomaticUpdateMode({ automaticUpdates: false })).toBe('notify')
  })

  it('computes the next 6-hour check delay and treats null or future timestamps as due now', () => {
    expect(AUTO_UPDATE_CHECK_INTERVAL_MS).toBe(6 * 60 * 60 * 1000)
    const now = 1_700_000_000_000
    expect(nextAutoUpdateCheckDelayMs(null, now)).toBe(0)
    expect(nextAutoUpdateCheckDelayMs(now + 1_000, now)).toBe(0)
    expect(nextAutoUpdateCheckDelayMs(now - 2 * 60 * 60 * 1000, now)).toBe(4 * 60 * 60 * 1000)
    expect(nextAutoUpdateCheckDelayMs(now - 6 * 60 * 60 * 1000, now)).toBe(0)
  })
})
