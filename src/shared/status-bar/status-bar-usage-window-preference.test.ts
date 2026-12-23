import { describe, expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitBucket
} from '../agent-usage/rate-limits/rate-limit-types'
import {
  buildBucketWindowSelector,
  getStatusBarUsageWindowPreference,
  normalizeStatusBarUsageWindowOverrides,
  resolveStatusBarUsageWindow,
  setStatusBarUsageWindowPreference
} from './status-bar-usage-window-preference'

const claudeLimits: ProviderRateLimits = {
  provider: 'claude',
  session: { usedPercent: 20, windowMinutes: 300, resetsAt: null, resetDescription: null },
  weekly: { usedPercent: 80, windowMinutes: 10_080, resetsAt: null, resetDescription: null },
  fableWeekly: { usedPercent: 40, windowMinutes: 10_080, resetsAt: null, resetDescription: null },
  monthly: null,
  updatedAt: 1,
  error: null,
  status: 'ok'
}

const agyBucket: RateLimitBucket = {
  id: '3p-weekly',
  name: 'Claude and GPT models · Weekly',
  group: 'Claude and GPT models',
  usedPercent: 65,
  windowMinutes: 10_080,
  resetsAt: null,
  resetDescription: null
}

const agyLimits: ProviderRateLimits = {
  provider: 'antigravity',
  session: null,
  weekly: null,
  buckets: [agyBucket],
  updatedAt: 1,
  error: null,
  status: 'ok'
}

describe('statusBarUsageWindow preference persistence', () => {
  it('round-trips explicit pins per provider and strips auto/invalid entries', () => {
    const dirty = {
      claude: ' weekly ',
      codex: 'session',
      antigravity: buildBucketWindowSelector(agyBucket),
      grok: 'auto',
      'not-a-provider': 'weekly'
    }
    const normalized = normalizeStatusBarUsageWindowOverrides(dirty)
    expect(normalized).toEqual({
      claude: 'weekly',
      codex: 'session',
      antigravity: 'bucket:3p-weekly'
    })
    expect(JSON.parse(JSON.stringify(normalized))).toEqual(normalized)

    const updated = setStatusBarUsageWindowPreference(normalized, 'claude', 'auto')
    expect(updated).toEqual({ codex: 'session', antigravity: 'bucket:3p-weekly' })
    expect(getStatusBarUsageWindowPreference(updated, 'claude')).toBe('auto')
    expect(normalizeStatusBarUsageWindowOverrides({ claude: 'unknown-window' })).toEqual({})
    expect(normalizeStatusBarUsageWindowOverrides('weekly')).toEqual({})
  })
})

describe('resolveStatusBarUsageWindow', () => {
  it('resolves fixed windows and returns null for auto or missing windows', () => {
    expect(resolveStatusBarUsageWindow(claudeLimits, 'auto')).toBeNull()
    expect(resolveStatusBarUsageWindow(claudeLimits, undefined)).toBeNull()
    expect(resolveStatusBarUsageWindow(claudeLimits, 'weekly')?.window.usedPercent).toBe(80)
    expect(resolveStatusBarUsageWindow(claudeLimits, 'monthly')).toBeNull()
  })

  it('matches model buckets by stable id or name and misses cleanly', () => {
    expect(buildBucketWindowSelector(agyBucket)).toBe('bucket:3p-weekly')
    expect(resolveStatusBarUsageWindow(agyLimits, 'bucket:3p-weekly')?.window).toBe(agyBucket)
    const byName = buildBucketWindowSelector({ name: agyBucket.name })
    expect(resolveStatusBarUsageWindow(agyLimits, byName)?.window).toBe(agyBucket)
    expect(resolveStatusBarUsageWindow(agyLimits, 'bucket:missing-pool')).toBeNull()
  })
})
