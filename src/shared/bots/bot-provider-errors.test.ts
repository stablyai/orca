import { describe, expect, it } from 'vitest'
import {
  BotProviderError,
  classifyProviderHttpFailure,
  redactProviderSecrets,
  redactProviderSecretsDeep
} from './bot-provider-errors'

describe('bot-provider-errors (A09, A10)', () => {
  it('classifies auth, quota, rate limit, model, redirect, and server errors distinctly (A10)', () => {
    const auth401 = classifyProviderHttpFailure({
      status: 401,
      body: JSON.stringify({
        type: 'error',
        error: { type: 'authentication_error', message: 'invalid x-api-key' }
      }),
      headers: { 'request-id': 'req_auth_401' },
      providerId: 'prov-a'
    })
    expect(auth401.code).toBe('auth_failed')
    expect(auth401.requestId).toBe('req_auth_401')
    expect(auth401.retryable).toBe(false)

    const quota402 = classifyProviderHttpFailure({
      status: 400,
      body: JSON.stringify({
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message: 'Your credit balance is too low to access the Anthropic API.'
        }
      }),
      headers: { 'request-id': 'req_quota_400' },
      providerId: 'prov-a'
    })
    expect(quota402.code).toBe('quota_exceeded')
    expect(quota402.requestId).toBe('req_quota_400')
    expect(quota402.retryable).toBe(false)

    const rate429 = classifyProviderHttpFailure({
      status: 429,
      body: JSON.stringify({
        type: 'error',
        error: { type: 'rate_limit_error', message: 'Number of request tokens exceeded rate limit' }
      }),
      headers: { 'x-request-id': 'req_rate_429' },
      providerId: 'prov-a'
    })
    expect(rate429.code).toBe('rate_limited')
    expect(rate429.requestId).toBe('req_rate_429')
    expect(rate429.retryable).toBe(true)

    const model404 = classifyProviderHttpFailure({
      status: 404,
      body: JSON.stringify({
        type: 'error',
        error: { type: 'not_found_error', message: 'model: claude-nonexistent-99' }
      }),
      headers: { 'request-id': 'req_model_404' },
      providerId: 'prov-a'
    })
    expect(model404.code).toBe('model_unavailable')
    expect(model404.requestId).toBe('req_model_404')
    expect(model404.retryable).toBe(false)

    const server502 = classifyProviderHttpFailure({
      status: 502,
      body: 'Bad Gateway',
      headers: {},
      providerId: 'prov-a'
    })
    expect(server502.code).toBe('protocol_error')
    expect(server502.retryable).toBe(true)
  })

  it('never collapses generic 400 invalid request errors into quota_exceeded (A10)', () => {
    const err = classifyProviderHttpFailure({
      status: 400,
      body: JSON.stringify({
        type: 'error',
        error: { type: 'invalid_request_error', message: 'messages: field required' }
      }),
      headers: { 'request-id': 'req_proto_400' },
      providerId: 'prov-a'
    })
    expect(err.code).toBe('protocol_error')
    expect(err.retryable).toBe(false)
  })

  it('redacts explicit secrets and common API key / header patterns from text and errors (A09)', () => {
    const fakeKey = 'sk-ant-api03-TESTFAKEKEYVALUE1234567890abcdef'
    const raw = `Auth failed for x-api-key: ${fakeKey} and Authorization: Bearer sk-live-secret987654321`
    const scrubbed = redactProviderSecrets(raw, [fakeKey])
    expect(scrubbed).not.toContain(fakeKey)
    expect(scrubbed).not.toContain('sk-live-secret987654321')
    expect(scrubbed).toContain('[REDACTED]')

    const err = new BotProviderError('auth_failed', `Rejected key ${fakeKey}`, {
      secrets: [fakeKey],
      requestId: 'req_123'
    })
    expect(err.message).not.toContain(fakeKey)
    expect(err.requestId).toBe('req_123')
  })

  it('fails closed with a redaction placeholder when redactProviderSecretsDeep reaches max depth (N4c)', () => {
    const fakeKey = 'gw_live_deep_secret_value_999888777'
    let deep: Record<string, unknown> = { secret: `hidden ${fakeKey}` }
    for (let i = 0; i < 20; i += 1) {
      deep = { level: deep }
    }

    const scrubbed = redactProviderSecretsDeep(deep, [fakeKey])
    const serialized = JSON.stringify(scrubbed)
    expect(serialized).not.toContain(fakeKey)
    expect(serialized).toContain('[REDACTED:max-depth]')
  })

  it('leaves text and deep values untouched when secrets is empty and enforces word boundaries on secret patterns (N5)', () => {
    const ordinaryText =
      'Running task-runner-configuration with example sk-ant-api03-USERDOCEXAMPLE12345 and Bearer abcdef0123456789xyz'
    expect(redactProviderSecrets(ordinaryText)).toBe(ordinaryText)
    expect(redactProviderSecrets(ordinaryText, [])).toBe(ordinaryText)
    expect(redactProviderSecrets(ordinaryText, ['   '])).toBe(ordinaryText)

    let deepOrdinary: Record<string, unknown> = {
      note: 'task-runner-configuration sk-ant-api03-USERDOCEXAMPLE12345'
    }
    for (let i = 0; i < 20; i += 1) {
      deepOrdinary = { nested: deepOrdinary }
    }
    expect(redactProviderSecretsDeep(deepOrdinary, [])).toBe(deepOrdinary)

    // Even in provider mode with active secrets, word boundaries must protect normal hyphenated words
    const fakeKey = 'gw_provider_key_active_123456'
    const mixedText = `task-runner-configuration flask-sqlalchemy-extension foo-sk-12345678901234 rejected ${fakeKey} and sk-live-secret123456789`
    const scrubbed = redactProviderSecrets(mixedText, [fakeKey])
    expect(scrubbed).toContain('task-runner-configuration')
    expect(scrubbed).toContain('flask-sqlalchemy-extension')
    expect(scrubbed).toContain('foo-sk-12345678901234')
    expect(scrubbed).not.toContain(fakeKey)
    expect(scrubbed).not.toContain('sk-live-secret123456789')
  })

  it('redacts secrets and API key patterns embedded in requestId for classifyProviderHttpFailure and BotProviderError', () => {
    const fakeKey = 'gw_live_reqid_secret_99887766'
    const classified = classifyProviderHttpFailure({
      status: 401,
      body: JSON.stringify({
        type: 'error',
        error: { type: 'authentication_error', message: 'invalid key' }
      }),
      headers: {
        'request-id': `req_err_${fakeKey}_sk-ant-api03-LEAKEDREQID12345`
      },
      providerId: 'prov-reqid',
      secrets: [fakeKey]
    })
    expect(classified.requestId).not.toBeNull()
    expect(classified.requestId).not.toContain(fakeKey)
    expect(classified.requestId).toContain('[REDACTED]')

    const patternOnly = classifyProviderHttpFailure({
      status: 500,
      body: 'Internal error',
      headers: {
        'x-request-id': 'req_500 sk-ant-api03-LEAKEDREQID99999'
      }
    })
    expect(patternOnly.requestId).not.toContain('sk-ant-api03-LEAKEDREQID99999')
    expect(patternOnly.requestId).toContain('[REDACTED]')

    const err = new BotProviderError('auth_failed', 'auth failed', {
      requestId: `req_err_${fakeKey}`,
      secrets: [fakeKey]
    })
    expect(err.requestId).not.toContain(fakeKey)
    expect(err.requestId).toContain('[REDACTED]')
  })
})
