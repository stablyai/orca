import { describe, expect, it } from 'vitest'
import {
  findTlsTrustErrorCode,
  formatTlsTrustErrorMessage,
  TLS_TRUST_SETTINGS_HINT,
  withTlsTrustErrorHint
} from './tls-certificate-error'
import { linearMessage } from '../../main/linear/issues/context/linear-access-errors'
import { requestConnector } from '../../main/connector-cloud/connector-cloud-request'
import { webhookReadValue } from '../../main/webhooks/webhook-cloud-routes'
import { z } from 'zod'

function codedError(message: string, code: string): Error & { code: string } {
  return Object.assign(new Error(message), { code })
}

describe('tls-certificate-error', () => {
  it('extracts untrusted CA codes across fetch causes, Linear SDK raw wrappers, and AggregateError', () => {
    const undiciFetchError = new TypeError('fetch failed', {
      cause: codedError('self-signed certificate in certificate chain', 'SELF_SIGNED_CERT_IN_CHAIN')
    })
    expect(findTlsTrustErrorCode(undiciFetchError)).toBe('SELF_SIGNED_CERT_IN_CHAIN')

    const linearSdkError = Object.assign(new Error('Fetch failed'), {
      raw: new TypeError('fetch failed', {
        cause: codedError(
          'unable to verify the first certificate',
          'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
        )
      })
    })
    expect(findTlsTrustErrorCode(linearSdkError)).toBe('UNABLE_TO_VERIFY_LEAF_SIGNATURE')

    const aggregate = new AggregateError(
      [
        codedError('connection refused', 'ECONNREFUSED'),
        codedError('unable to get local issuer certificate', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY')
      ],
      'Multiple transport errors'
    )
    expect(findTlsTrustErrorCode(aggregate)).toBe('UNABLE_TO_GET_ISSUER_CERT_LOCALLY')

    expect(findTlsTrustErrorCode(new Error('net::ERR_CERT_AUTHORITY_INVALID'))).toBe(
      'ERR_CERT_AUTHORITY_INVALID'
    )
  })

  it('ignores non-CA errors and handles cyclic cause chains safely', () => {
    expect(findTlsTrustErrorCode(codedError('refused', 'ECONNREFUSED'))).toBeNull()
    expect(findTlsTrustErrorCode(codedError('expired', 'CERT_HAS_EXPIRED'))).toBeNull()
    expect(findTlsTrustErrorCode(codedError('altname', 'ERR_TLS_CERT_ALTNAME_INVALID'))).toBeNull()

    const cyclic: Error & { cause?: unknown } = new Error('loop')
    cyclic.cause = cyclic
    expect(findTlsTrustErrorCode(cyclic)).toBeNull()
  })

  it('formats actionable TLS errors for Linear and Connector/Webhooks instead of opaque fetch failures', async () => {
    const linearError = Object.assign(new Error('Fetch failed'), {
      raw: new TypeError('fetch failed', {
        cause: codedError(
          'self-signed certificate in certificate chain',
          'SELF_SIGNED_CERT_IN_CHAIN'
        )
      })
    })
    const formatted = formatTlsTrustErrorMessage(linearError)
    expect(formatted).toBe(
      `TLS certificate verification failed (SELF_SIGNED_CERT_IN_CHAIN). ${TLS_TRUST_SETTINGS_HINT}`
    )
    expect(linearMessage(linearError)).toBe(formatted)

    const wrapped = withTlsTrustErrorHint(linearError)
    expect(wrapped).toBeInstanceOf(Error)
    if (wrapped instanceof Error) {
      expect(wrapped.message).toBe(formatted)
      expect(wrapped.cause).toBe(linearError)
    }
    const nonTlsError = codedError('connection refused', 'ECONNREFUSED')
    expect(withTlsTrustErrorHint(nonTlsError)).toBe(nonTlsError)

    const connectorResult = await requestConnector(
      {
        url: 'https://connector.example.test/v1/webhooks',
        fetchImpl: () =>
          Promise.reject(
            new TypeError('fetch failed', {
              cause: codedError(
                'self-signed certificate in certificate chain',
                'SELF_SIGNED_CERT_IN_CHAIN'
              )
            })
          )
      },
      z.object({ ok: z.boolean() })
    )
    expect(connectorResult).toEqual({
      ok: false,
      status: null,
      error: 'tls_untrusted',
      reason: 'SELF_SIGNED_CERT_IN_CHAIN',
      retryAfterMs: null
    })
    expect(() => webhookReadValue(connectorResult)).toThrow('tls_untrusted')
  })
})
