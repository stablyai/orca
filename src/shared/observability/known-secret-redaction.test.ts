import { describe, expect, it } from 'vitest'
import { rememberKnownSecret } from './known-secret-redaction'
import { redactString } from './redactor'

describe('known secret redaction', () => {
  it('masks a whole provider token that contains a shorter known value', () => {
    rememberKnownSecret('SHORT_KEY', 'ghp_aa')
    expect(redactString(`token ghp_${'a'.repeat(36)} end`)).toBe(
      'token [redacted:github-token] end'
    )
  })

  it('masks a short value only as a whole token', () => {
    rememberKnownSecret('PIN', '7391')
    expect(redactString('received 7391')).toBe('received [redacted:PIN]')
    expect(redactString('port 17391')).toBe('port 17391')
  })

  it('leaves an earlier mask whole on a repeat pass', () => {
    rememberKnownSecret('TAG_WORD', 'labeled')
    expect(redactString('[redacted:labeled-kv] and labeled')).toBe(
      '[redacted:labeled-kv] and [redacted:TAG_WORD]'
    )
  })
})
