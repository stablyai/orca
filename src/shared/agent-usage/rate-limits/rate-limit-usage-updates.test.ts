import { expect, it } from 'vitest'
import { readAccountUsageDelta } from './rate-limit-usage-updates'

it('rejects an entire usage delta when any update entry is malformed', () => {
  const rateLimits = {
    provider: 'claude',
    session: null,
    weekly: null,
    updatedAt: 12,
    error: null,
    status: 'ok'
  }
  const update = { provider: 'claude', accountId: null, rateLimits, isFetching: false }
  const delta = { type: 'usageDelta', rosterRevision: 1, updates: [update] }

  expect(readAccountUsageDelta(delta)).toEqual(delta)
  for (const invalid of [
    null,
    12,
    {},
    { provider: 'claude', accountId: null, rateLimits },
    { ...update, rateLimits: { ...rateLimits, provider: 'codex' } },
    { ...update, rateLimits: { ...rateLimits, session: {} } },
    { ...update, rateLimits: { provider: 'claude', updatedAt: 12 } }
  ]) {
    expect(readAccountUsageDelta({ ...delta, updates: [update, invalid] })).toBeNull()
  }
})
