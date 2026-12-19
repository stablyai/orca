import { getSecretStore, hasSecretStore, type SecretStoreFormat } from './secret-store'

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

/** Refuses a credential save before any file is touched when OS-backed protection is required but sealing is unavailable. */
export function assertCredentialSaveAllowed(format?: SecretStoreFormat): void {
  if (!isOsBackedCredentialProtectionRequired()) {
    return
  }
  if (!hasSecretStore()) {
    throw new Error(osBackedProtectionRefusal('Host secret storage is not initialized'))
  }
  const store = getSecretStore()
  const sealing = store.describeSealing?.()
  if (!store.isEncryptionAvailable(format) || sealing?.kind === 'none') {
    throw new Error(
      osBackedProtectionRefusal(
        sealing?.kind === 'none'
          ? sealing.reason
          : (store.describeProtectionGap() ??
              'OS keychain encryption is unavailable on this system')
      )
    )
  }
}

function osBackedProtectionRefusal(detail: string): string {
  return (
    `Cannot save credential: OS-backed protection is required but unavailable (${detail}). ` +
    'Your existing credential was left unchanged. Install or unlock an OS keyring, ' +
    'then try saving again, or turn off "Require OS-backed protection for credentials" ' +
    'in Settings > Privacy.'
  )
}
