import { afterEach, describe, expect, it } from 'vitest'
import {
  forgetKnownSecretValuesForTest,
  knownSecretValues,
  redactKnownSecretValues,
  rememberKnownSecretValue,
  secretEchoForms
} from './known-secret-values'
import { spansOfCopies } from './redaction-spans'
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

    // The JWT detector scans instead of using a regex; a value holding a JWT's start still takes it all.
    rememberKnownSecretValue('zq-value-eyJ')
    const jwtRest = `${'H'.repeat(12)}.${'P'.repeat(12)}.${'S'.repeat(12)}`
    expect(redactString(`token zq-value-eyJ${jwtRest} end`)).toBe('token [redacted:jwt] end')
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

  it('redacts a credential whose label, Bearer word or URL scheme is part of a value, whole', () => {
    rememberKnownSecretValue('Bearer zq-start-1188')
    rememberKnownSecretValue('PASSWORD=zq-start-2299')
    rememberKnownSecretValue('https://zq-start-3300')
    expect(redactString('sent Bearer zq-start-1188.privateSuffix end')).toBe(
      'sent [redacted:labeled-kv] end'
    )
    expect(redactString('set PASSWORD=zq-start-2299-privateSuffix end')).toBe(
      'set [redacted:labeled-kv] end'
    )
    expect(redactString('see https://zq-start-3300:privateSuffix@example.test/p')).toBe(
      'see [redacted]@example.test/p'
    )
  })

  it('redacts the URL, form and JSON encoded copies of a value', () => {
    const value = 'zq+plain/value=1188 "x"'
    rememberKnownSecretValue(value)
    const copies = [
      encodeURIComponent(value),
      new URLSearchParams({ k: value }).toString().slice(2),
      JSON.stringify(value).slice(1, -1),
      JSON.stringify(value).slice(1, -1).replaceAll('/', '\\/')
    ]
    for (const copy of copies) {
      expect(redactKnownSecretValues(`child said ${copy} end`)).toBe('child said [redacted] end')
    }
  })

  it('keeps every value for the whole run, however many were handed out', () => {
    const many = Array.from({ length: 300 }, (_, i) => `zq-many-values-${i}`)
    for (const value of many) {
      rememberKnownSecretValue(value)
    }
    expect(redactKnownSecretValues(`first ${many[0]}, last ${many[299]}`)).toBe(
      'first [redacted], last [redacted]'
    )
  })

  it('redacts a credential whose label went out with a credential the value took along', () => {
    rememberKnownSecretValue('abcdefgh')
    // The .env value holding the known value also holds the next credential's label.
    expect(redactString('FOO=abcdefgh password=\nsensitive-value')).toBe(
      'FOO=[redacted:env-value]\n[redacted:labeled-kv]'
    )
    expect(redactString('DEBUG=abcdefgh Bearer\nprivate-token-value')).toBe(
      'DEBUG=[redacted:env-value]'
    )
  })

  it('redacts a Bearer token right after a value, which the mark would glue to it', () => {
    rememberKnownSecretValue('saved-key-1234-')
    expect(redactString('sent saved-key-1234-Bearer secret-token-value')).toBe(
      'sent [redacted][redacted:labeled-kv]'
    )
  })

  it('redacts a hundred thousand known Bearer values quickly', () => {
    rememberKnownSecretValue('Bearer zq-bearer-value-1188')
    const text = 'Bearer zq-bearer-value-1188 '.repeat(100_000)
    const started = performance.now()
    const out = redactString(text)
    // Checking each credential against every value took about 4.5 s here; now about 0.1 s.
    expect(performance.now() - started).toBeLessThan(2000)
    expect(out).toBe('[redacted:labeled-kv] '.repeat(100_000))
  })

  it('redacts a URL encoded copy whose escapes are lower or mixed case', () => {
    rememberKnownSecretValue('abc/def+ghi')
    for (const copy of ['abc%2fdef%2bghi', 'abc%2Fdef%2bghi', 'abc%2fdef%2Bghi']) {
      expect(redactKnownSecretValues(`got ${copy} end`)).toBe('got [redacted] end')
    }
    expect(
      spansOfCopies(Buffer.from('got abc%2fdef%2Bghi'), [Buffer.from('abc%2Fdef%2Bghi')])
    ).toEqual([{ start: 4, end: 19, tag: null }])
    // Plain letters stay case-sensitive, and a value starting with hex digits after a % still matches.
    expect(redactKnownSecretValues('ABC%2FDEF%2BGHI')).toBe('ABC%2FDEF%2BGHI')
    rememberKnownSecretValue('2fabcdefgh')
    expect(redactKnownSecretValues('x%2fabcdefgh')).toBe('x%[redacted]')
  })

  it('returns one span for copies of a value that overlap, and keeps adjacent copies apart', () => {
    const run = 8 * 1024 * 1024
    expect(spansOfCopies('a'.repeat(run), ['a'.repeat(8)])).toEqual([
      { start: 0, end: run, tag: null }
    ])
    expect(spansOfCopies(Buffer.alloc(run, 'a'), [Buffer.from('aaaaaaaa')])).toEqual([
      { start: 0, end: run, tag: null }
    ])
    expect(spansOfCopies('abcdefghabcdefgh', ['abcdefgh'])).toEqual([
      { start: 0, end: 8, tag: null },
      { start: 8, end: 16, tag: null }
    ])
  })

  it('keeps redacting after a value with a lone surrogate, which encodeURIComponent rejects', () => {
    expect(() => secretEchoForms('abcdefg\uD800h')).not.toThrow()
    rememberKnownSecretValue('abcdefg\uD800h')
    rememberKnownSecretValue('second-key-123')
    expect(redactKnownSecretValues('got second-key-123 and abcdefg\uD800h')).toBe(
      'got [redacted] and [redacted]'
    )
  })
})
