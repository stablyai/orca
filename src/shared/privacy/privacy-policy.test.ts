import {
  getKnownPRAutoRefreshCadenceForHost,
  getPRAutoRefreshCadenceForHost,
  setHostTrackerPrivacy,
  setPRAutoRefreshCadenceForHost
} from '../source-control/hosted-review/review-refresh-policy'
import { expect, it } from 'vitest'
import {
  allowAutomaticTrackerReads,
  allowBackgroundAiHelpers,
  allowBackgroundProviderProbes,
  allowBackgroundTelemetry,
  allowBackgroundUpdatesAndRules,
  allowPassiveRemoteMedia,
  isPrivacyModeEnabled
} from './privacy-policy'

it('pauses every optional background policy only with the explicit privacy override', () => {
  const backgroundPolicies = [
    allowAutomaticTrackerReads,
    allowBackgroundAiHelpers,
    allowBackgroundProviderProbes,
    allowBackgroundTelemetry,
    allowBackgroundUpdatesAndRules,
    allowPassiveRemoteMedia
  ]
  expect(isPrivacyModeEnabled({ privacyModeEnabled: true })).toBe(true)
  for (const allows of backgroundPolicies) {
    expect(allows({ privacyModeEnabled: true })).toBe(false)
    expect(allows({ privacyModeEnabled: false })).toBe(true)
    expect(allows({})).toBe(true)
    expect(allows(null)).toBe(true)
  }
})

it('holds a remote host’s automatic reads off while its saved cadence is written', () => {
  const host = 'privacy-test-host'
  setHostTrackerPrivacy(host, { privacyModeEnabled: true })
  setPRAutoRefreshCadenceForHost(host, 'minimal')
  try {
    expect(getPRAutoRefreshCadenceForHost(host)).toBe('off')
    expect(getKnownPRAutoRefreshCadenceForHost(host)).toBe('minimal')
    setHostTrackerPrivacy(host, { privacyModeEnabled: false })
    expect(getPRAutoRefreshCadenceForHost(host)).toBe('minimal')
  } finally {
    setHostTrackerPrivacy(host, null)
    setPRAutoRefreshCadenceForHost(host, null)
  }
})
