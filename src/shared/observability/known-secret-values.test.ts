import { afterEach, describe, expect, it } from 'vitest'
import {
  forgetKnownSecretValuesForTest,
  knownSecretValues,
  redactKnownSecretValues,
  rememberKnownSecretValue
} from './known-secret-values'
import { redactString } from './redactor'

const KEY = 'zq-plain-looking-value-1188'

afterEach(() => forgetKnownSecretValuesForTest())

describe('known secret values', () => {
  it('redacts a value Orca handed to a program wherever it shows up in a log line', () => {
    // No pattern knows this shape, so without the registry it would pass through.
    expect(redactString(`child said ${KEY}`)).toBe(`child said ${KEY}`)
    rememberKnownSecretValue(KEY)
    expect(redactString(`child said ${KEY}`)).toBe('child said [redacted]')
    expect(redactKnownSecretValues(`${KEY}${KEY}`)).toBe('[redacted][redacted]')
  })

  it('keeps the longer of two overlapping values whole, and skips short ones', () => {
    rememberKnownSecretValue('abcdefgh')
    rememberKnownSecretValue('abcdefgh-longer')
    rememberKnownSecretValue('short')
    expect(knownSecretValues()).toEqual(['abcdefgh-longer', 'abcdefgh'])
    expect(redactKnownSecretValues('x abcdefgh-longer y abcdefgh short')).toBe(
      'x [redacted] y [redacted] short'
    )
  })

  it('redacts a provider token that overlaps a known value whole, from either side', () => {
    rememberKnownSecretValue('abcdefgh')
    const containing = `ghp_abcdefgh${'Z'.repeat(28)}`
    expect(redactString(`token ${containing} end`)).toBe('token [redacted:github-token] end')

    const longer = `ghp_${'A'.repeat(36)}-tail`
    rememberKnownSecretValue(longer)
    expect(redactString(`token ${longer} end`)).toBe('token [redacted:github-token] end')
    expect(redactString(`plain abcdefgh and ghp_${'B'.repeat(36)}`)).toBe(
      'plain [redacted] and [redacted:github-token]'
    )
  })

  it('leaves the rest of a credential a known value starts to the detectors after it', () => {
    rememberKnownSecretValue('abcdefgh')
    rememberKnownSecretValue('PASSWORD')
    expect(redactString('sent Bearer abcdefgh.privateSuffix end')).toBe(
      'sent [redacted:labeled-kv] end'
    )
    expect(redactString('PASSWORD=unrelated-sensitive-value')).toBe(
      '[redacted]=[redacted:env-value]'
    )
    expect(redactString('set PASSWORD=unrelated-sensitive-value')).toBe(
      'set [redacted]=[redacted:labeled-kv]'
    )
    expect(redactString('ABCDEFGH_URL=https://example.test/x')).toBe(
      'ABCDEFGH_URL=[redacted:env-value]'
    )
    expect(redactString('https://abcdefgh-user:pw@example.test/p')).toBe(
      'https://[redacted]@example.test/p'
    )
    // Plain text keeps today's mark, and a second pass changes nothing.
    const once = redactString('child said abcdefgh, then Bearer abcdefgh.tail')
    expect(once).toBe('child said [redacted], then [redacted:labeled-kv]')
    expect(redactString(once)).toBe(once)
  })
})
