import { describe, expect, it } from 'vitest'
import { satisfiesSemver, validSemverRange } from './semver-range'
import { parseSemver, validSemver } from './semver-version'

describe('semver', () => {
  it('parses and compares strict SemVer 2.0.0 versions with safe-integer and length bounds', () => {
    const a = parseSemver('v1.2.3-alpha.1+build.001')
    const b = parseSemver('1.2.3-alpha.11')
    const c = parseSemver('1.2.3')
    expect(a?.version).toBe('1.2.3-alpha.1')
    expect(a?.prerelease).toEqual(['alpha', 1])
    expect(a?.build).toEqual(['build', '001'])
    expect(a?.compare(b!)).toBe(-1)
    expect(b?.compare(c!)).toBe(-1)
    expect(c?.compare('1.2.3')).toBe(0)

    // MAX_SAFE_INTEGER stays a string prerelease id (exact node-semver parity for updater-fallback).
    const maxSafePre = parseSemver('1.2.3-9007199254740991')
    expect(maxSafePre?.prerelease).toEqual(['9007199254740991'])
    expect(parseSemver('9007199254740991.0.0')?.major).toBe(Number.MAX_SAFE_INTEGER)
    expect(parseSemver('9007199254740992.0.0')).toBeNull()
    expect(validSemver('01.2.3')).toBeNull()
    expect(validSemver('1.2.3-01')).toBeNull()
    expect(validSemver(`1.2.3-${'a'.repeat(251)}`)).toBeNull()
  })

  it('evaluates caret, tilde, hyphen, x-range, comparator, and union ranges with prerelease rules', () => {
    expect(validSemverRange('')).toBe('*')
    expect(validSemverRange('*')).toBe('*')
    expect(validSemverRange('^1.2.3')).toBe('>=1.2.3 <2.0.0-0')
    expect(validSemverRange('^0.2.3')).toBe('>=0.2.3 <0.3.0-0')
    expect(validSemverRange('^0.0.3')).toBe('>=0.0.3 <0.0.4-0')
    expect(validSemverRange('~1.2.3')).toBe('>=1.2.3 <1.3.0-0')
    expect(validSemverRange('~> 1.2')).toBe('>=1.2.0 <1.3.0-0')
    expect(validSemverRange('1.2 - 2.3.4')).toBe('>=1.2.0 <=2.3.4')
    expect(validSemverRange('>= 18.17.0 || >= 20.5.0')).toBe('>=18.17.0||>=20.5.0')
    expect(validSemverRange('> = 1.2.3')).toBeNull()
    expect(validSemverRange('< = 1.2.3')).toBeNull()
    expect(validSemverRange('*.1')).toBeNull()
    expect(validSemverRange('1.*.2')).toBeNull()
    expect(validSemverRange('workspace:*')).toBeNull()

    expect(satisfiesSemver('1.2.3-alpha.2', '^1.2.3-alpha.1')).toBe(true)
    expect(satisfiesSemver('1.2.4-alpha.1', '^1.2.3-alpha.1')).toBe(false)
    expect(satisfiesSemver('1.2.4-alpha.1', '^1.2.3-alpha.1', { includePrerelease: true })).toBe(
      true
    )
    expect(satisfiesSemver('2.0.0-0', '^1.2.3', { includePrerelease: true })).toBe(false)
    expect(satisfiesSemver('20.11.1', '>=18.17.0 || >=20.5.0')).toBe(true)
    expect(satisfiesSemver('18.16.9', '>=18.17.0 || >=20.5.0')).toBe(false)
    expect(satisfiesSemver('1.2.3', `1.2.3-${'0'.repeat(10_000)}!`)).toBe(false)
  })

  it('matches node-semver on null-set trailing tokens, operator trimming, and build-stripped hyphens', () => {
    expect(validSemverRange('<0.0.0-0 invalid')).toBeNull()
    expect(validSemverRange('>* invalid')).toBeNull()
    expect(validSemverRange('>* garbage || 1.2.3')).toBeNull()
    expect(satisfiesSemver('1.2.3', '>* garbage || 1.2.3')).toBe(false)
    expect(validSemverRange('1.2.3 || <0.0.0-0 bogus')).toBeNull()

    expect(validSemverRange('== 1.x')).toBeNull()
    expect(validSemverRange('v= 1.x')).toBeNull()
    expect(validSemverRange('~> = 1.2.3')).toBeNull()
    expect(validSemverRange('~ v= 1.2.3')).toBeNull()
    expect(validSemverRange('^ v= 1.2.3')).toBeNull()
    expect(validSemverRange('> =>*1.2.3')).toBeNull()
    expect(validSemverRange('>= +build 1.2.3')).toBeNull()

    expect(validSemverRange('1.2.3 - 2.3.4 +build')).toBe('>=1.2.3 <=2.3.4')
    expect(validSemverRange('1.2.3 - 2.3.4 +a +b')).toBeNull()
    expect(validSemverRange('+a +b +c 1.2.3 - 2.3.4')).toBeNull()
  })
})
