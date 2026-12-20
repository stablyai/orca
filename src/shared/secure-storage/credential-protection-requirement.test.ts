import { afterEach, describe, expect, it } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretSealing,
  type SecretStore
} from './secret-store'
import {
  _resetRequireOsBackedCredentialProtectionForTests,
  assertCredentialSaveAllowed,
  credentialProtectionRefusalCause,
  isCredentialProtectionRefusal,
  isOsBackedCredentialProtectionRequired,
  isTrustedOsBackedSealing,
  resolveCredentialSaveSealing,
  setRequireOsBackedCredentialProtectionResolver
} from './credential-protection-requirement'

function fakeStore(overrides: Partial<SecretStore> = {}): SecretStore {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext) => Buffer.from(plaintext, 'utf8'),
    decryptString: (ciphertext) => ciphertext.toString('utf8'),
    describeProtectionGap: () => null,
    ...overrides
  }
}

function install(
  store: SecretStore | null,
  sealing: SecretSealing | undefined,
  required: boolean
): void {
  if (store) {
    setSecretStore(sealing === undefined ? store : { ...store, describeSealing: () => sealing })
  }
  setRequireOsBackedCredentialProtectionResolver(() => required)
}

describe('credential-protection-requirement resolver registration', () => {
  afterEach(() => {
    _resetRequireOsBackedCredentialProtectionForTests()
    _resetSecretStoreForTests()
  })

  it('reads unset as off and a registered startup resolver as the live setting', () => {
    expect(isOsBackedCredentialProtectionRequired()).toBe(false)
    let setting = true
    setRequireOsBackedCredentialProtectionResolver(() => setting)
    expect(isOsBackedCredentialProtectionRequired()).toBe(true)
    setting = false
    expect(isOsBackedCredentialProtectionRequired()).toBe(false)
    setRequireOsBackedCredentialProtectionResolver(null)
    expect(isOsBackedCredentialProtectionRequired()).toBe(false)
  })
})

describe('resolveCredentialSaveSealing trust taxonomy', () => {
  afterEach(() => {
    _resetRequireOsBackedCredentialProtectionForTests()
    _resetSecretStoreForTests()
  })

  it('seals with explicit OS-keychain sealing when required', () => {
    install(fakeStore(), { kind: 'os-keychain' }, true)
    expect(resolveCredentialSaveSealing()).toEqual({
      seal: true,
      refusal: null,
      sealing: { kind: 'os-keychain' },
      osSealed: true,
      persistOsSealed: true
    })
  })

  it('refuses host-key sealing when required but seals with it when not required', () => {
    const hostKey: SecretSealing = { kind: 'host-key', warning: 'host-held key warning' }
    install(fakeStore(), hostKey, true)
    const refused = resolveCredentialSaveSealing()
    expect(refused.seal).toBe(false)
    expect(refused.refusal).toContain('host-key')
    expect(refused.refusal).toContain('host-held key warning')

    install(fakeStore(), hostKey, false)
    expect(resolveCredentialSaveSealing()).toEqual({
      seal: true,
      refusal: null,
      sealing: hostKey,
      osSealed: false,
      persistOsSealed: false
    })
  })

  it('refuses unknown sealing (no describeSealing) when required', () => {
    install(fakeStore(), undefined, true)
    const decision = resolveCredentialSaveSealing()
    expect(decision.seal).toBe(false)
    expect(decision.refusal).toContain('does not report OS-keychain sealing')
  })

  it('refuses basic_text/obfuscated backends reported as sealing none, with their reason', () => {
    install(
      fakeStore(),
      { kind: 'none', reason: 'Secrets are obfuscated with a built-in key' },
      true
    )
    const decision = resolveCredentialSaveSealing()
    expect(decision.seal).toBe(false)
    expect(decision.refusal).toContain('obfuscated with a built-in key')
  })

  it('refuses unavailable encryption and a missing store when required', () => {
    install(
      fakeStore({
        isEncryptionAvailable: () => false,
        describeProtectionGap: () => 'no OS keyring here'
      }),
      { kind: 'none', reason: 'no OS keyring here' },
      true
    )
    expect(resolveCredentialSaveSealing().refusal).toContain('no OS keyring here')

    _resetSecretStoreForTests()
    setRequireOsBackedCredentialProtectionResolver(() => true)
    expect(resolveCredentialSaveSealing().refusal).toContain('not initialized')
  })

  it('refuses mock-keychain sealing even when it reports os-keychain', () => {
    install(fakeStore({ mockKeychain: () => true }), { kind: 'os-keychain' }, true)
    const decision = resolveCredentialSaveSealing()
    expect(decision.seal).toBe(false)
    expect(decision.refusal).toContain('test mock')
  })

  it('keeps legacy availability-only behavior when the requirement is off', () => {
    install(fakeStore({ isEncryptionAvailable: () => false }), { kind: 'none', reason: 'x' }, false)
    expect(resolveCredentialSaveSealing()).toEqual({
      seal: false,
      refusal: null,
      sealing: { kind: 'none', reason: 'x' },
      osSealed: false,
      persistOsSealed: false
    })
  })

  it('reports trusted OS sealing without persisting the marker while the requirement is off', () => {
    install(fakeStore(), { kind: 'os-keychain' }, false)
    const decision = resolveCredentialSaveSealing()
    expect(decision.osSealed).toBe(true)
    expect(decision.persistOsSealed).toBe(false)
  })

  it('fails closed on availability probe exceptions whether or not the requirement is on', () => {
    const throwing = fakeStore({
      isEncryptionAvailable: () => {
        throw new Error('keyring probe exploded')
      }
    })
    install(throwing, { kind: 'os-keychain' }, true)
    const requiredDecision = resolveCredentialSaveSealing()
    expect(requiredDecision.seal).toBe(false)
    expect(requiredDecision.refusal).toContain('OS-backed protection is required')
    expect(requiredDecision.refusal).toContain('keyring probe exploded')

    install(throwing, { kind: 'os-keychain' }, false)
    const offDecision = resolveCredentialSaveSealing()
    expect(offDecision.seal).toBe(false)
    expect(offDecision.refusal).toBe('keyring probe exploded')
    expect(() => assertCredentialSaveAllowed()).toThrow('keyring probe exploded')
  })

  it('never resolves to a plaintext save when the secret store is missing', () => {
    _resetSecretStoreForTests()
    setRequireOsBackedCredentialProtectionResolver(() => false)
    const offDecision = resolveCredentialSaveSealing()
    expect(offDecision.seal).toBe(false)
    expect(offDecision.refusal).toContain('not initialized')

    setRequireOsBackedCredentialProtectionResolver(() => true)
    const requiredDecision = resolveCredentialSaveSealing()
    expect(requiredDecision.seal).toBe(false)
    expect(requiredDecision.refusal).toContain('OS-backed protection is required')
  })

  it('recognizes IPC-wrapped refusals and extracts the unwrapped cause', () => {
    const wrapped = new Error(
      "Error invoking remote method 'opencodeGoCredentials:saveApiKey': Error: Cannot save credential: OS-backed protection is required but unavailable (no OS keyring)."
    )
    expect(isCredentialProtectionRefusal(wrapped)).toBe(true)
    expect(credentialProtectionRefusalCause(wrapped)).toBe(
      'Cannot save credential: OS-backed protection is required but unavailable (no OS keyring).'
    )
    expect(credentialProtectionRefusalCause(new Error('other'))).toBeNull()
  })

  it('isTrustedOsBackedSealing accepts only explicit non-mock os-keychain sealing', () => {
    install(fakeStore(), { kind: 'os-keychain' }, false)
    expect(isTrustedOsBackedSealing()).toBe(true)

    install(fakeStore(), { kind: 'host-key', warning: 'w' }, false)
    expect(isTrustedOsBackedSealing()).toBe(false)

    install(fakeStore({ mockKeychain: () => true }), { kind: 'os-keychain' }, false)
    expect(isTrustedOsBackedSealing()).toBe(false)

    install(
      fakeStore({
        isEncryptionAvailable: () => {
          throw new Error('probe failed')
        }
      }),
      { kind: 'os-keychain' },
      false
    )
    expect(isTrustedOsBackedSealing()).toBe(false)

    _resetSecretStoreForTests()
    expect(isTrustedOsBackedSealing()).toBe(false)
  })

  it('assertCredentialSaveAllowed throws identifiable refusals and passes trusted saves', () => {
    install(fakeStore(), { kind: 'host-key', warning: 'host-held' }, true)
    let caught: unknown
    try {
      assertCredentialSaveAllowed()
    } catch (error) {
      caught = error
    }
    expect(isCredentialProtectionRefusal(caught)).toBe(true)
    expect(isCredentialProtectionRefusal(new Error('some other failure'))).toBe(false)
    expect(
      isCredentialProtectionRefusal('Cannot save credential: OS-backed protection is required')
    ).toBe(false)

    install(fakeStore(), { kind: 'os-keychain' }, true)
    expect(() => assertCredentialSaveAllowed()).not.toThrow()
  })
})
