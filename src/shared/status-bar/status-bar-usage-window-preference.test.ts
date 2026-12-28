import { describe, expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitBucket
} from '../agent-usage/rate-limits/rate-limit-types'
import {
  applyStatusBarUsageWindowOverridesPatch,
  buildBucketWindowSelector,
  diffStatusBarUsageWindowOverrides,
  getStatusBarUsageWindowPreference,
  listStatusBarUsageWindowOptions,
  MAX_STATUS_BAR_USAGE_WINDOW_PREFERENCE_LENGTH,
  normalizeStatusBarUsageWindowOverrides,
  normalizeStatusBarUsageWindowPreference,
  resolveStatusBarUsageWindow,
  setStatusBarUsageWindowPreference
} from './status-bar-usage-window-preference'

const OPTION_LABELS = {
  auto: 'Auto',
  session: '5h window',
  weekly: 'Weekly window',
  fableWeekly: 'Fable',
  monthly: 'Monthly'
}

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

  it('prefers an exact bucket id match over another bucket name match', () => {
    const first: RateLimitBucket = {
      id: 'pool-a',
      name: 'pool-b',
      usedPercent: 11,
      windowMinutes: 10_080,
      resetsAt: null,
      resetDescription: null
    }
    const second: RateLimitBucket = {
      id: 'pool-b',
      name: 'Pool B',
      usedPercent: 22,
      windowMinutes: 10_080,
      resetsAt: null,
      resetDescription: null
    }
    const limits: ProviderRateLimits = { ...agyLimits, buckets: [first, second] }
    const resolved = resolveStatusBarUsageWindow(limits, 'bucket:pool-b')
    expect(resolved?.window).toBe(second)
    expect(resolved?.bucketName).toBe('Pool B')

    const options = listStatusBarUsageWindowOptions(limits, OPTION_LABELS, 'bucket:pool-b')
    expect(options.find((option) => option.value === 'bucket:pool-b')?.bucketName).toBe('Pool B')
    // A selector not offered by any bucket id falls back to matching by bucket name.
    expect(resolveStatusBarUsageWindow(limits, 'bucket:Pool%20B')?.window).toBe(second)
  })
})

describe('statusBarUsageWindow selector length bounds', () => {
  const bucketWithId = (id: string): RateLimitBucket => ({
    id,
    name: `Pool ${id.slice(0, 4)}`,
    usedPercent: 30,
    windowMinutes: 10_080,
    resetsAt: null,
    resetDescription: null
  })

  it('omits buckets whose selector exceeds the maximum preference length', () => {
    const tooLong = bucketWithId('中'.repeat(22))
    expect(buildBucketWindowSelector(tooLong).length).toBeGreaterThan(
      MAX_STATUS_BAR_USAGE_WINDOW_PREFERENCE_LENGTH
    )
    const limits: ProviderRateLimits = { ...agyLimits, buckets: [tooLong] }
    const options = listStatusBarUsageWindowOptions(limits, OPTION_LABELS)
    expect(options.map((option) => option.kind)).toEqual(['auto'])
    // Raw unencoded input fits the raw length gate but expands past the limit once canonicalized.
    expect(normalizeStatusBarUsageWindowPreference(`bucket:${'中'.repeat(22)}`)).toBe('auto')
  })

  it('keeps a canonical selector that fits within the limit across re-normalization', () => {
    const fits = bucketWithId('中'.repeat(20))
    const selector = buildBucketWindowSelector(fits)
    expect(selector.length).toBeLessThanOrEqual(MAX_STATUS_BAR_USAGE_WINDOW_PREFERENCE_LENGTH)
    expect(normalizeStatusBarUsageWindowPreference(selector)).toBe(selector)
    const limits: ProviderRateLimits = { ...agyLimits, buckets: [fits] }
    expect(listStatusBarUsageWindowOptions(limits, OPTION_LABELS).map((o) => o.value)).toContain(
      selector
    )
  })
})

describe('statusBarUsageWindow overrides per-provider patch', () => {
  it('diffs only changed or cleared providers without carrying unrelated pins from another host', () => {
    const previousHostMap = { claude: 'weekly', codex: 'monthly' }
    const editedMap = setStatusBarUsageWindowPreference(
      setStatusBarUsageWindowPreference(previousHostMap, 'kimi', 'session'),
      'codex',
      'auto'
    )
    const patch = diffStatusBarUsageWindowOverrides(previousHostMap, editedMap)
    expect(patch).toEqual({ codex: undefined, kimi: 'session' })
    expect('claude' in patch).toBe(false)
  })

  it('applies a patch onto the destination host map without dropping its unrelated pins', () => {
    const destinationMap = { gemini: 'monthly', codex: 'session' }
    const merged = applyStatusBarUsageWindowOverridesPatch(destinationMap, {
      codex: undefined,
      kimi: 'weekly'
    })
    expect(merged).toEqual({ gemini: 'monthly', kimi: 'weekly' })
    expect(applyStatusBarUsageWindowOverridesPatch(destinationMap, {})).toEqual(destinationMap)
  })
})
