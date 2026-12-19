import { describe, expect, it } from 'vitest'
import { HOST_ACCOUNT_SIGN_IN_FAILURE_COPY } from '../agent-accounts/host-account-sign-in-types'
import { ANTIGRAVITY_HOST_COPY } from './antigravity-host-copy'
import { HOST_COPY } from './host-copy'
import { HostCopyError, hostCopyDataCode } from './host-copy-error'

const ANTIGRAVITY_CODES = [
  'antigravitySigningInSelectLater',
  'antigravityIdentifyUnreachable',
  'antigravityKeychainUnanswered',
  'antigravityKeychainDenied',
  'antigravityMultipleSignInRequests'
] as const

describe('HostCopyError', () => {
  it('keeps the English each Antigravity host site sent before codes', () => {
    expect(ANTIGRAVITY_HOST_COPY).toEqual({
      antigravitySigningInSelectLater:
        'Antigravity is signing in. Select an account after it finishes.',
      antigravityIdentifyUnreachable:
        'Could not reach Google to identify the Antigravity account; nothing was saved.',
      antigravityKeychainUnanswered: "The keychain didn't answer. Unlock it and try again.",
      antigravityKeychainDenied:
        "Quibo was denied access to agy's login in the keychain. Allow it when asked to show or switch accounts.",
      antigravityMultipleSignInRequests: 'Antigravity started more than one Google sign-in request.'
    })
    for (const code of ANTIGRAVITY_CODES) {
      const error = new HostCopyError(code)
      expect(error.message).toBe(HOST_COPY[code])
      expect(error.data).toEqual({ hostCopy: { code } })
      expect(String(error)).toBe(`Error: ${HOST_COPY[code]}`)
    }
  })

  it('fills params in one pass, so a param holding a slot stays verbatim', () => {
    const error = new HostCopyError('skillSourceRepo', { name: '{{name}} & co' })
    expect(error.message).toBe('Repo {{name}} & co')
    expect(error.data).toEqual({
      hostCopy: { code: 'skillSourceRepo', params: { name: '{{name}} & co' } }
    })
    expect(new HostCopyError('skillSourceRepo').message).toBe('Repo {{name}}')
  })

  it('reads a code only from a well-formed data.hostCopy', () => {
    expect(hostCopyDataCode(new HostCopyError('antigravityKeychainDenied').data)).toBe(
      'antigravityKeychainDenied'
    )
    for (const data of [undefined, null, 'x', {}, { hostCopy: null }, { hostCopy: { code: 1 } }]) {
      expect(hostCopyDataCode(data)).toBeNull()
    }
  })

  it('keeps family codes apart from the sign-in failure codes sharing errorCode', () => {
    const shared = Object.keys(HOST_COPY).filter((code) =>
      Object.hasOwn(HOST_ACCOUNT_SIGN_IN_FAILURE_COPY, code)
    )
    expect(shared).toEqual([])
  })
})
