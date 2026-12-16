import { expect, it } from 'vitest'
import { indexAccountUsageObservations } from '../agent-usage/rate-limits/account-usage-observations'
import type {
  ProviderRateLimits,
  UsageRateLimitSource
} from '../agent-usage/rate-limits/rate-limit-types'
import {
  activeCooldownKeys,
  clearFallbackCooldownAfterSuccess,
  clearFallbackCooldownsAfterReadings,
  createProviderRecoveryCheck
} from './account-fallback-cooldowns'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000
const UNTIL = NOW + 4 * HOUR
// Guessed fallback start: UNTIL minus the 5h default guess window.
const START = UNTIL - 5 * HOUR

const settings = {
  accountCooldowns: { claude: { c: UNTIL } },
  accountFallbackCooldowns: { claude: { c: UNTIL } }
}

function obsWithRoom(source: UsageRateLimitSource | undefined) {
  const reading: ProviderRateLimits = {
    provider: 'claude',
    updatedAt: NOW,
    status: 'ok',
    error: null,
    session: {
      usedPercent: 0,
      resetsAt: NOW + HOUR,
      windowMinutes: 300,
      resetDescription: null
    },
    weekly: null,
    usageMetadata: {
      readingAccount: { accountId: 'c', runtime: 'host', wslDistro: null },
      ...(source ? { source } : {})
    }
  }
  return indexAccountUsageObservations(null, [{ accountId: 'c', rateLimits: reading }])
}

it('does not treat a delayed live-session receipt as recovery evidence', () => {
  const live = obsWithRoom('live-session')
  // The statusline reading stamps receipt time, so its updatedAt passes the
  // stale-window guard even when measured before the stop. It must neither
  // clear the cooldowns nor suppress the guessed cooldown.
  expect(clearFallbackCooldownsAfterReadings(settings, 'claude', live)).toBeNull()
  expect(activeCooldownKeys(settings, 'claude', live, NOW)).toEqual(['c'])
  expect(createProviderRecoveryCheck('claude', live)('c', START)).toBe(false)
})

it('still clears guessed cooldowns on authoritative readings and successful turns', () => {
  const oauth = obsWithRoom('oauth')
  expect(clearFallbackCooldownsAfterReadings(settings, 'claude', oauth)?.accountCooldowns).toEqual({
    claude: {}
  })
  expect(activeCooldownKeys(settings, 'claude', oauth, NOW)).toEqual([])
  expect(createProviderRecoveryCheck('claude', oauth)('c', START)).toBe(true)

  // Successful-turn recovery is a separate qualifying path and is unaffected.
  expect(clearFallbackCooldownAfterSuccess(settings, 'claude', 'c', NOW)?.accountCooldowns).toEqual(
    { claude: {} }
  )
})
