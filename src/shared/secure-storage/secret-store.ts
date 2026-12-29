/** Inject safeStorage-compatible encryption without Electron imports in plain-Node hosts. Unavailable sealing
 * returns false; callers choose degradation (persistence keeps prior sealed blobs). Report protection gaps to users. */

/** How strongly new secrets get sealed, for callers that refuse weak storage. */
export type SecretSealing =
  | { kind: 'os-keychain' }
  /** A key kept on this host; `warning` says who can still unseal. */
  | { kind: 'host-key'; warning: string }
  | { kind: 'none'; reason: string }

/** Narrow opt-in async protection/seal/unseal adapter (e.g. Darwin desktop Antigravity vault); does not opt other stores into async crypto. */
export type AsyncSecretProtectionAdapter = {
  isProtectedAsync(): Promise<boolean>
  sealAsync(plainText: string): Promise<Buffer>
  unsealAsync(cipher: Buffer): Promise<string>
  /** Why the OS key is unusable and how to recover, without touching the keychain. */
  describeRefusal(): string
}

export type SecretStore = {
  isEncryptionAvailable(format?: SecretStoreFormat): boolean
  encryptString(plainText: string): Buffer
  /** Seals off the caller's thread where the host can; absent stores seal through encryptString. */
  encryptStringAsync?(plainText: string, format?: SecretStoreFormat): Promise<Buffer>
  decryptString(cipher: Buffer): string
  /** Unseals off the caller's thread where the host can; absent stores unseal through decryptString. */
  decryptStringAsync?(cipher: Buffer, format?: SecretStoreFormat): Promise<string>
  /** Which app this is, whether or not it can seal right now. */
  isHeadlessServer?: true
  /** Report weak/no protection separately from capability: marking weak backends unavailable would skip decryption
   * and hide existing credentials. Null means protected; a message describes the gap. */
  describeProtectionGap(): string | null
  /** Absent on stores that cannot tell; callers treat that as unsealed. */
  describeSealing?(): SecretSealing
  /** True when the OS keychain is a test mock that seals with a fixed password. */
  mockKeychain?(): boolean
  /** Optional real-async protection/seal/unseal adapter without synchronous fallback. */
  asyncProtection?: AsyncSecretProtectionAdapter
}

/** Files shared by both desktop runtime owners use the original Electron safeStorage format. */
export type SecretStoreFormat = 'electron-sync'

/** Starts every file the headless server seals; the NUL separates them from legacy plaintext. */
export const ORCAD_SEAL_HEADER = Buffer.from([0x00, 0x4f, 0x48, 0x01])

export function hasOrcadSealHeader(raw: Buffer): boolean {
  return raw.subarray(0, ORCAD_SEAL_HEADER.length).equals(ORCAD_SEAL_HEADER)
}

/** Keep the installed store through vi.resetModules; a module-local slot would disappear from re-imported graphs. */
const SLOT = Symbol.for('orca.host.secretStore')

type Slot = { [SLOT]?: SecretStore | null }

function slot(): Slot {
  return globalThis as unknown as Slot
}

function read(): SecretStore | null {
  return slot()[SLOT] ?? null
}

export function setSecretStore(store: SecretStore): void {
  slot()[SLOT] = store
}

export function getSecretStore(): SecretStore {
  const current = read()
  if (!current) {
    throw new Error(
      'SecretStore not initialized — call setSecretStore() during startup before reading or writing secrets'
    )
  }
  return current
}

export function hasSecretStore(): boolean {
  return read() !== null
}

/** Test-only: drop the installed store so suites do not leak one across files. */
export function _resetSecretStoreForTests(): void {
  slot()[SLOT] = null
}
