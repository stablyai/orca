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
})
