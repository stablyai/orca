import {
  getSecretStore,
  hasSecretStore,
  type SecretSealing,
  type SecretStore,
  type SecretStoreFormat
} from './secret-store'

const SLOT = Symbol.for('orca.host.requireOsBackedCredentialProtection')

type Slot = { [SLOT]?: (() => boolean) | null }

function slot(): Slot {
  return globalThis as unknown as Slot
}

export function setRequireOsBackedCredentialProtectionResolver(
  resolver: (() => boolean) | null
): void {
  slot()[SLOT] = resolver
}

/** Unset (plain-Node hosts, orcad daemons) means the requirement is off. */
export function isOsBackedCredentialProtectionRequired(): boolean {
  return slot()[SLOT]?.() === true
}

export function _resetRequireOsBackedCredentialProtectionForTests(): void {
  slot()[SLOT] = null
}

export const CREDENTIAL_PROTECTION_REFUSAL_PREFIX =
  'Cannot save credential: OS-backed protection is required'

/** True for errors this module refused a save with, so callers can show the cause instead of a generic failure. */
export function isCredentialProtectionRefusal(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith(CREDENTIAL_PROTECTION_REFUSAL_PREFIX)
}

export type CredentialSaveSealingDecision = {
  /** Seal with the secret store instead of the plaintext fallback. */
  seal: boolean
  /** Refuse the save before any file is touched; null when the save may proceed. */
  refusal: string | null
}

/**
 * The one authoritative write-time decision for a credential save. Only explicit OS-keychain
 * sealing counts as trusted: unknown sealing, host-key sealing, basic_text/obfuscated backends
 * (reported as sealing `none`), mock keychains, and unavailable encryption all refuse when the
 * requirement is on. When it is off, availability alone decides sealing, preserving host-key
 * and other legacy fallbacks.
 */
export function resolveCredentialSaveSealing(
  format?: SecretStoreFormat
): CredentialSaveSealingDecision {
  const required = isOsBackedCredentialProtectionRequired()
  if (!hasSecretStore()) {
    return required
      ? { seal: false, refusal: refusalMessage('Host secret storage is not initialized') }
      : { seal: false, refusal: null }
  }
  const store = getSecretStore()
  let available = false
  try {
    available = store.isEncryptionAvailable(format)
  } catch {
    available = false
  }
  if (!required) {
    return { seal: available, refusal: null }
  }
  const sealing = store.describeSealing?.()
  const trusted = available && sealing?.kind === 'os-keychain' && store.mockKeychain?.() !== true
  if (trusted) {
    return { seal: true, refusal: null }
  }
  return { seal: false, refusal: refusalMessage(untrustedSealingDetail(store, available, sealing)) }
}

function untrustedSealingDetail(
  store: SecretStore,
  available: boolean,
  sealing: SecretSealing | undefined
): string {
  if (available && sealing?.kind === 'os-keychain' && store.mockKeychain?.() === true) {
    return 'the OS keychain is a test mock sealed with a fixed password'
  }
  if (sealing?.kind === 'none') {
    return sealing.reason
  }
  if (!available) {
    return store.describeProtectionGap() ?? 'OS keychain encryption is unavailable on this system'
  }
  if (sealing?.kind === 'host-key') {
    return `only host-key sealing is available (${sealing.warning}); an OS keychain is required`
  }
  if (!sealing) {
    return 'the secret store does not report OS-keychain sealing'
  }
  return store.describeProtectionGap() ?? 'OS keychain encryption is unavailable on this system'
}

/** Refuses a credential save before any file is touched when OS-backed protection is required but sealing is not trusted. */
export function assertCredentialSaveAllowed(format?: SecretStoreFormat): void {
  const decision = resolveCredentialSaveSealing(format)
  if (decision.refusal) {
    throw new Error(decision.refusal)
  }
}

function refusalMessage(detail: string): string {
  return (
    `${CREDENTIAL_PROTECTION_REFUSAL_PREFIX} but unavailable (${detail}). ` +
    'Your existing credential was left unchanged. Install or unlock an OS keyring, ' +
    'then try saving again, or turn off "Require OS-backed protection for credentials" ' +
    'in Settings > Privacy.'
  )
}
