import { describe, expect, it } from 'vitest'
import type { ApiKeyFields } from './api-keys-types'
import { checkApiKeyFields } from './api-key-validation'
import {
  apiKeyLimitsWidened,
  apiKeyLocalDay,
  apiKeyUsesToday,
  isApiKeyDailyLimit,
  readApiKeyDayUsage,
  readApiKeyMethods
} from './api-key-use-limits'

const fields: ApiKeyFields = {
  name: 'KEY',
  service: 'Svc',
  allowedHosts: ['api.svc.test'],
  attach: { kind: 'header', header: 'X-Api-Key' },
  envAllowed: false,
  agentAccess: { mode: 'ask' },
  allowedMethods: ['GET'],
  dailyLimit: 100
}

describe('API key methods and daily limit', () => {
  it('reads methods into the fixed order once each, and refuses anything else', () => {
    expect(readApiKeyMethods(['delete', 'GET', 'GET', 'post'])).toEqual(['GET', 'POST', 'DELETE'])
    expect(readApiKeyMethods(['GET', 'TRACE'])).toBeNull()
    expect(readApiKeyMethods('GET')).toBeNull()
    expect(readApiKeyMethods([1])).toBeNull()
  })

  it('takes a whole daily limit from 1 to a million, or null for none', () => {
    expect([null, 1, 100, 1_000_000].every(isApiKeyDailyLimit)).toBe(true)
    expect([0, -1, 1.5, 1_000_001, Number.NaN, '5', undefined].some(isApiKeyDailyLimit)).toBe(false)
  })

  it('counts uses on the local day only', () => {
    const morning = new Date(2026, 11, 3, 0, 0).getTime()
    const night = new Date(2026, 11, 3, 23, 59).getTime()
    const tomorrow = new Date(2026, 11, 4, 0, 0).getTime()
    expect(apiKeyLocalDay(morning)).toBe('2026-12-03')
    expect(apiKeyUsesToday({ day: '2026-12-03', count: 7 }, night)).toBe(7)
    expect(apiKeyUsesToday({ day: '2026-12-03', count: 7 }, tomorrow)).toBe(0)
    expect(apiKeyUsesToday(null, night)).toBe(0)
    expect(readApiKeyDayUsage({ day: '2026-12-03', count: 2 })).toEqual({
      day: '2026-12-03',
      count: 2
    })
    expect(readApiKeyDayUsage({ day: 'today', count: 2 })).toBeNull()
    expect(readApiKeyDayUsage({ day: '2026-12-03', count: -1 })).toBeNull()
  })

  it('calls an added method or a higher or no limit a widening, and narrowing not', () => {
    const current = { allowedMethods: ['GET' as const, 'POST' as const], dailyLimit: 100 }
    expect(apiKeyLimitsWidened(current, { ...current, allowedMethods: ['GET', 'PUT'] })).toBe(true)
    expect(apiKeyLimitsWidened(current, { ...current, dailyLimit: 101 })).toBe(true)
    expect(apiKeyLimitsWidened(current, { ...current, dailyLimit: null })).toBe(true)
    expect(apiKeyLimitsWidened(current, { allowedMethods: ['GET'], dailyLimit: 10 })).toBe(false)
    expect(
      apiKeyLimitsWidened({ ...current, dailyLimit: null }, { ...current, dailyLimit: 5 })
    ).toBe(false)
  })

  it('checks the fields Settings saves', () => {
    expect(checkApiKeyFields({ ...fields, allowedMethods: [] })).toEqual({
      ok: false,
      message: 'Pick at least one HTTP method.'
    })
    expect(checkApiKeyFields({ ...fields, dailyLimit: 0 })).toMatchObject({ ok: false })
    expect(checkApiKeyFields({ ...fields, dailyLimit: Number.NaN })).toMatchObject({ ok: false })
    const checked = checkApiKeyFields({
      ...fields,
      allowedMethods: ['POST', 'GET'],
      dailyLimit: null
    })
    expect(checked.ok && checked.fields).toMatchObject({
      allowedMethods: ['GET', 'POST'],
      dailyLimit: null
    })
  })
})
