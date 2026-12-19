import { describe, expect, it } from 'vitest'
import {
  describeNativeChatRetryStatus,
  formatNativeChatRetryLabel
} from './native-chat-retry-status'

describe('native-chat-retry-status', () => {
  it('selects all five retry copy families across countdown and attempt combinations', () => {
    expect(
      describeNativeChatRetryStatus({ kind: 'rate_limited', attempt: 1, maxAttempts: 5 }, 12)
    ).toEqual({
      key: 'rateLimitedRetryingInAttempts',
      duration: '12s',
      attempt: 1,
      maxAttempts: 5
    })
    expect(describeNativeChatRetryStatus({ kind: 'rate_limited' }, 8)).toEqual({
      key: 'rateLimitedRetryingIn',
      duration: '8s'
    })
    expect(
      describeNativeChatRetryStatus({ kind: 'rate_limited', attempt: 2, maxAttempts: 5 }, 0)
    ).toEqual({
      key: 'rateLimitedRetryingAttempts',
      attempt: 2,
      maxAttempts: 5
    })
    expect(describeNativeChatRetryStatus({ kind: 'rate_limited' }, 0)).toEqual({
      key: 'rateLimitedRetrying'
    })

    expect(
      describeNativeChatRetryStatus({ kind: 'server_busy', attempt: 2, maxAttempts: 5 }, 15)
    ).toEqual({
      key: 'serverBusyRetryingInAttempts',
      duration: '15s',
      attempt: 2,
      maxAttempts: 5
    })
    expect(describeNativeChatRetryStatus({ kind: 'server_busy' }, 15)).toEqual({
      key: 'serverBusyRetryingIn',
      duration: '15s'
    })
    expect(
      describeNativeChatRetryStatus({ kind: 'server_busy', attempt: 2, maxAttempts: 5 }, 0)
    ).toEqual({
      key: 'serverBusyRetryingAttempts',
      attempt: 2,
      maxAttempts: 5
    })
    expect(describeNativeChatRetryStatus({ kind: 'server_busy' }, 0)).toEqual({
      key: 'serverBusyRetrying'
    })

    expect(
      describeNativeChatRetryStatus({ kind: 'connection_error', attempt: 1, maxAttempts: 3 }, 4)
    ).toEqual({
      key: 'connectionProblemRetryingInAttempts',
      duration: '4s',
      attempt: 1,
      maxAttempts: 3
    })
    expect(describeNativeChatRetryStatus({ kind: 'connection_error' }, 4)).toEqual({
      key: 'connectionProblemRetryingIn',
      duration: '4s'
    })
    expect(
      describeNativeChatRetryStatus({ kind: 'connection_error', attempt: 1, maxAttempts: 3 }, 0)
    ).toEqual({
      key: 'connectionProblemRetryingAttempts',
      attempt: 1,
      maxAttempts: 3
    })
    expect(describeNativeChatRetryStatus({ kind: 'connection_error' }, 0)).toEqual({
      key: 'connectionProblemRetrying'
    })

    expect(
      describeNativeChatRetryStatus(
        { kind: 'server_error', httpStatus: 502, attempt: 2, maxAttempts: 4 },
        9
      )
    ).toEqual({
      key: 'temporaryErrorStatusRetryingInAttempts',
      duration: '9s',
      attempt: 2,
      maxAttempts: 4,
      status: 502
    })
    expect(describeNativeChatRetryStatus({ kind: 'server_error', httpStatus: 504 }, 9)).toEqual({
      key: 'temporaryErrorStatusRetryingIn',
      duration: '9s',
      status: 504
    })
    expect(
      describeNativeChatRetryStatus(
        { kind: 'server_error', httpStatus: 500, attempt: 1, maxAttempts: 4 },
        0
      )
    ).toEqual({
      key: 'temporaryErrorStatusRetryingAttempts',
      attempt: 1,
      maxAttempts: 4,
      status: 500
    })
    expect(describeNativeChatRetryStatus({ kind: 'server_error', httpStatus: 408 }, 0)).toEqual({
      key: 'temporaryErrorStatusRetrying',
      status: 408
    })

    expect(
      describeNativeChatRetryStatus({ kind: 'server_error', attempt: 3, maxAttempts: 5 }, 6)
    ).toEqual({
      key: 'temporaryErrorRetryingInAttempts',
      duration: '6s',
      attempt: 3,
      maxAttempts: 5
    })
    expect(describeNativeChatRetryStatus({ kind: 'server_error' }, 6)).toEqual({
      key: 'temporaryErrorRetryingIn',
      duration: '6s'
    })
    expect(
      describeNativeChatRetryStatus({ kind: 'server_error', attempt: 3, maxAttempts: 5 }, 0)
    ).toEqual({
      key: 'temporaryErrorRetryingAttempts',
      attempt: 3,
      maxAttempts: 5
    })
    expect(describeNativeChatRetryStatus({ kind: 'server_error' }, 0)).toEqual({
      key: 'temporaryErrorRetrying'
    })
  })

  it('ignores invalid httpStatus values and omits status outside the temporaryErrorStatus family', () => {
    for (const invalidStatus of [0, 99, 600, 502.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const described = describeNativeChatRetryStatus(
        { kind: 'server_error', httpStatus: invalidStatus, attempt: 1, maxAttempts: 3 },
        0
      )
      expect(described).toEqual({
        key: 'temporaryErrorRetryingAttempts',
        attempt: 1,
        maxAttempts: 3
      })
      const label = formatNativeChatRetryLabel({
        kind: 'server_error',
        httpStatus: invalidStatus,
        attempt: 1,
        maxAttempts: 3
      })
      expect(label).toBe('Temporary error · retrying (1/3)')
      expect(label).not.toContain('{{status}}')
    }

    expect(describeNativeChatRetryStatus({ kind: 'server_busy', httpStatus: 503 }, 0)).toEqual({
      key: 'serverBusyRetrying'
    })
    expect(describeNativeChatRetryStatus({ kind: 'connection_error', httpStatus: 502 }, 0)).toEqual(
      {
        key: 'connectionProblemRetrying'
      }
    )
  })

  it('formats countdown-free fallback labels for every retry family', () => {
    expect(formatNativeChatRetryLabel({ kind: 'rate_limited', attempt: 1, maxAttempts: 10 })).toBe(
      'Rate limited · retrying (1/10)'
    )
    expect(formatNativeChatRetryLabel({ kind: 'server_busy', attempt: 2, maxAttempts: 5 })).toBe(
      'Server busy · retrying (2/5)'
    )
    expect(
      formatNativeChatRetryLabel({ kind: 'connection_error', attempt: 1, maxAttempts: 4 })
    ).toBe('Connection problem · retrying (1/4)')
    expect(formatNativeChatRetryLabel({ kind: 'connection_error' })).toBe(
      'Connection problem · retrying'
    )
    expect(
      formatNativeChatRetryLabel({
        kind: 'server_error',
        httpStatus: 502,
        attempt: 2,
        maxAttempts: 5
      })
    ).toBe('Temporary error · retrying (HTTP 502, 2/5)')
    expect(formatNativeChatRetryLabel({ kind: 'server_error', httpStatus: 504 })).toBe(
      'Temporary error · retrying (HTTP 504)'
    )
    expect(formatNativeChatRetryLabel({ kind: 'server_error' })).toBe('Temporary error · retrying')
  })
})
