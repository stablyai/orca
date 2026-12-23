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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Symbol.for slot owned by this module; only slot() reads or writes it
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

/** With the requirement off, a backend nobody could name counts as protected, as it did before. */
export function enforcedProtectionGap(
  gap: string | null,
  unknownBackend: boolean | undefined
): string | null {
  return unknownBackend && !isOsBackedCredentialProtectionRequired() ? null : gap
}

export const CREDENTIAL_PROTECTION_REFUSAL_PREFIX =
  'Cannot save credential: OS-backed protection is required'

/** A rotated sign-in that couldn't be saved: the old one is spent, so only reconnecting helps. */
export const REFRESHED_SIGN_IN_UNSAVED_MESSAGE = `${CREDENTIAL_PROTECTION_REFUSAL_PREFIX} to save the refreshed sign-in, but it became unavailable. Restore your system keychain, then reconnect.`

/** A save refused because OS-backed protection is required but unavailable; message carries the prefix above. */
export class CredentialProtectionRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CredentialProtectionRefusedError'
  }
}

/** True for errors this module refused a save with, including IPC-wrapped copies, so callers can show the cause. */
export function isCredentialProtectionRefusal(error: unknown): boolean {
  return credentialProtectionRefusalCause(error) !== null
}

/** The refusal text with any IPC/preload wrapping stripped; null when the error is not a refusal. */
export function credentialProtectionRefusalCause(error: unknown): string | null {
  if (!(error instanceof Error)) {
    return null
  }
  const index = error.message.indexOf(CREDENTIAL_PROTECTION_REFUSAL_PREFIX)
  return index === -1 ? null : error.message.slice(index)
}

export type CredentialSaveSealingDecision = {
  /** Seal with the secret store instead of the plaintext fallback. */
  seal: boolean
  /** Refuse the save before any file is touched; null when the save may proceed. */
  refusal: string | null
  /** Sealing captured at decision time; null when unknown or the store is missing/failed. */
  sealing: SecretSealing | null
  /** The seal is via an explicit trusted OS keychain now. */
  osSealed: boolean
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
    // A missing store is a startup bug either way: never let a save degrade to plaintext here.
    return {
      seal: false,
      refusal: required
        ? refusalMessage('Host secret storage is not initialized')
        : 'SecretStore not initialized — call setSecretStore() during startup before reading or writing secrets',
      sealing: null,
      osSealed: false
    }
  }
  const store = getSecretStore()
  let available: boolean
  try {
    available = store.isEncryptionAvailable(format)
  } catch (error) {
    const detail =
      error instanceof Error && error.message
        ? error.message
        : 'secret store availability check failed'
    return {
      seal: false,
      refusal: required ? refusalMessage(detail) : detail,
      sealing: null,
      osSealed: false
    }
  }
  let sealing: SecretSealing | null = null
  try {
    sealing = store.describeSealing?.() ?? null
  } catch {
    sealing = null
  }
  const trustedOsSealed =
    available && sealing?.kind === 'os-keychain' && store.mockKeychain?.() !== true
  if (!required) {
    return {
      seal: available,
      refusal: null,
      sealing,
      osSealed: trustedOsSealed
    }
  }
  if (trustedOsSealed) {
    return { seal: true, refusal: null, sealing, osSealed: true }
  }
  return {
    seal: false,
    refusal: refusalMessage(untrustedSealingDetail(store, available, sealing ?? undefined)),
    sealing,
    osSealed: false
  }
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

/** Explicit trusted OS-sealing right now: available, reports os-keychain, and is not a mock. Probe failures read as untrusted. */
export function isTrustedOsBackedSealing(format?: SecretStoreFormat): boolean {
  if (!hasSecretStore()) {
    return false
  }
  const store = getSecretStore()
  try {
    return (
      store.isEncryptionAvailable(format) &&
      store.describeSealing?.().kind === 'os-keychain' &&
      store.mockKeychain?.() !== true
    )
  } catch {
    return false
  }
}

/** Mock-keychain refusal for stores that seal outside the shared decision: only under the requirement. */
export function isMockKeychainRefusal(store: SecretStore): boolean {
  return isOsBackedCredentialProtectionRequired() && store.mockKeychain?.() === true
}

/** Sync sealing too weak to save under: unavailable, undescribed, none, or (when required) host-key/mock. */
export function isWeakSyncSealing(store: SecretStore): boolean {
  const sealing = store.describeSealing?.()
  return (
    !store.isEncryptionAvailable() ||
    sealing?.kind === 'none' ||
    !sealing ||
    (isOsBackedCredentialProtectionRequired() &&
      (sealing?.kind === 'host-key' || store.mockKeychain?.() === true))
  )
}

/** Refuses a credential save before any file is touched when OS-backed protection is required but sealing is not trusted. */
export function assertCredentialSaveAllowed(format?: SecretStoreFormat): void {
  const decision = resolveCredentialSaveSealing(format)
  if (decision.refusal) {
    throw new CredentialProtectionRefusedError(decision.refusal)
  }
}

/** The refusal text for a save blocked because required OS-backed sealing is unavailable. */
export function credentialProtectionRefusalMessage(detail: string): string {
  return refusalMessage(detail)
}

function refusalMessage(detail: string): string {
  return (
    `${CREDENTIAL_PROTECTION_REFUSAL_PREFIX} but unavailable (${detail}). ` +
    'Your existing credential was left unchanged. Install or unlock an OS keyring, ' +
    'then try saving again, or turn off "Require OS-backed protection for credentials" ' +
    'in Settings > Privacy.'
  )
}
