import { describe, expect, it } from 'vitest'
import { classifyRelayFailure } from './bot-model-relay-failure'

const detail = (text: string) => ({ text, audience: 'person' as const })

describe('model relay failure classifier', () => {
  it('classifies quota, rate limit, auth and engine failures', () => {
    expect(
      classifyRelayFailure({
        fact: { kind: 'usageLimitReached', usageLimit: { resetsAt: 5000 } }
      })
    ).toMatchObject({ reason: 'usage_limit', resetsAt: 5000 })
    expect(classifyRelayFailure({ fact: { kind: 'notSignedIn' } })?.reason).toBe('auth')
    expect(classifyRelayFailure({ fact: { kind: 'antigravityAuthUnreachable' } })?.reason).toBe(
      'provider_unavailable'
    )
    expect(classifyRelayFailure({ fact: { kind: 'providerExited' } })?.reason).toBe('provider_exit')
    expect(classifyRelayFailure({ fact: { kind: 'providerUnavailable' } })?.reason).toBe(
      'provider_unavailable'
    )
    expect(
      classifyRelayFailure({
        fact: { kind: 'providerUnavailable', retry: { status: 429 } }
      })?.reason
    ).toBe('rate_limited')
    expect(
      classifyRelayFailure({
        fact: {
          kind: 'providerResponseFailed',
          detail: detail('exceeded retry limit, last status: 429 Too Many Requests')
        },
        retryTexts: ['Reconnecting... 5/5', 'stream disconnected before completion']
      })?.reason
    ).toBe('rate_limited')
    expect(
      classifyRelayFailure({
        fact: {
          kind: 'providerResponseFailed',
          detail: detail('stream disconnected before completion: Transport error')
        }
      })?.reason
    ).toBe('provider_unavailable')
    expect(
      classifyRelayFailure({
        fact: {
          kind: 'providerResponseFailed',
          detail: detail('Individual quota reached. Resets in 2h30m.')
        }
      })?.reason
    ).toBe('usage_limit')
    expect(
      classifyRelayFailure({
        fact: {
          kind: 'providerResponseFailed',
          retry: { status: 401 },
          detail: detail('Authentication failed')
        }
      })?.reason
    ).toBe('auth')
    expect(
      classifyRelayFailure({
        fact: { kind: 'providerStartFailed', detail: detail('CLI exited with code 1') }
      })?.reason
    ).toBe('provider_exit')
  })

  it('never relays user stops, waiting turns, retries alone or ordinary failures', () => {
    expect(
      classifyRelayFailure({
        fact: { kind: 'usageLimitReached' },
        awaitingUser: true
      })
    ).toBeNull()
    expect(
      classifyRelayFailure({
        fact: { kind: 'usageLimitReached' },
        personStopped: true
      })
    ).toBeNull()
    expect(classifyRelayFailure({ fact: { kind: 'providerRetrying' } })).toBeNull()
    expect(classifyRelayFailure({ fact: { kind: 'cancelled' } })).toBeNull()
    expect(classifyRelayFailure({ fact: { kind: 'providerSafetyStopped' } })).toBeNull()
    expect(classifyRelayFailure({ fact: { kind: 'providerRejected' } })).toBeNull()
    expect(classifyRelayFailure({ fact: { kind: 'contextFull' } })).toBeNull()
    expect(classifyRelayFailure({ fact: { kind: 'modelUnavailable' } })).toBeNull()
    expect(
      classifyRelayFailure({
        fact: { kind: 'providerResponseFailed', detail: detail('ordinary API error') }
      })
    ).toBeNull()
    expect(
      classifyRelayFailure({
        fact: { kind: 'providerStartFailed', detail: detail('no such file or directory') }
      })
    ).toBeNull()
    expect(classifyRelayFailure({})).toBeNull()
  })
})
