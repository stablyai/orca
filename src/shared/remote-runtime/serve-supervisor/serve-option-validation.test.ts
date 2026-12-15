import { describe, expect, it } from 'vitest'
import { getServeOptionValidationError } from './serve-option-validation'

const BASE_MOBILE_PAIRING_OPTIONS = {
  noPairing: false,
  mobilePairing: true,
  recipeJson: false,
  projectRoot: null
} as const

describe('getServeOptionValidationError mobilePairing bind', () => {
  it('rejects loopback --bind addresses including expanded IPv6 and IPv4-mapped spellings', () => {
    for (const bind of [
      '127.0.0.1',
      '127.5.5.5',
      '::1',
      '0:0:0:0:0:0:0:1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      'localhost'
    ]) {
      expect(getServeOptionValidationError({ ...BASE_MOBILE_PAIRING_OPTIONS, bind })).toContain(
        'loopback --bind'
      )
    }
  })

  it('accepts pinned network interface binds, wildcards, and omitted --bind', () => {
    for (const bind of [
      undefined,
      null,
      '0.0.0.0',
      '::',
      '192.168.1.10',
      '100.64.0.1',
      'fd7a:115c:a1e0::1'
    ]) {
      expect(getServeOptionValidationError({ ...BASE_MOBILE_PAIRING_OPTIONS, bind })).toBeNull()
    }
  })
})
