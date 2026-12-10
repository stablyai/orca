import { E2EE_V2_MLKEM768_RUNTIME_CAPABILITY } from '../pairing/device-key-capability'
import type { MobileE2EEV2Kem } from './mobile-e2ee-v2-contract'

// Hosts (by pinned public key) whose authenticated status advertised hybrid ML-KEM; older hosts reject `kems` in hello.
export type PairedE2EEKemHostStore = {
  // null: storage not hydrated yet, so the dial stays classical.
  supports: (hostPublicKeyB64: string) => boolean | null
  record: (hostPublicKeyB64: string, supported: boolean) => void
}

const MLKEM768_HYBRID_OFFER: readonly MobileE2EEV2Kem[] = ['mlkem768-x25519']

export function pairedE2EEKemOffer(
  store: PairedE2EEKemHostStore,
  hostPublicKeyB64: string
): readonly MobileE2EEV2Kem[] | undefined {
  return store.supports(hostPublicKeyB64) === true ? MLKEM768_HYBRID_OFFER : undefined
}

/** Only status replies over this host's pinned E2EE channel count; a missing list leaves the record alone. */
export function observePairedE2EEKemStatus(
  store: PairedE2EEKemHostStore,
  hostPublicKeyB64: string,
  method: string,
  response: unknown
): void {
  if (method !== 'status.get' || !hostPublicKeyB64 || !isRecord(response) || response.ok !== true) {
    return
  }
  const capabilities = isRecord(response.result) ? response.result.capabilities : undefined
  if (Array.isArray(capabilities)) {
    store.record(hostPublicKeyB64, capabilities.includes(E2EE_V2_MLKEM768_RUNTIME_CAPABILITY))
  }
}

/**
 * A KEM hello refused before ready (e.g. the host was rolled back) drops the record, so the next dial is
 * classical v2 and its authenticated status re-learns support. Keyed on that hello's own offer, not the
 * shared store, which another connection may have changed meanwhile.
 */
export function forgetPairedE2EEKemAfterRefusal(
  store: PairedE2EEKemHostStore,
  hostPublicKeyB64: string,
  offered: boolean
): boolean {
  if (offered) {
    store.record(hostPublicKeyB64, false)
  }
  return offered
}

/** A bounded, persisted host-key set; `load`/`save` adapt localStorage or AsyncStorage. */
export function createPairedE2EEKemHostStore(io: {
  load: () => Promise<readonly string[]> | readonly string[]
  save: (hosts: readonly string[]) => void | Promise<void>
}): PairedE2EEKemHostStore & { hydrate: () => Promise<void> } {
  let hosts: Set<string> | null = null
  const pending = new Map<string, boolean>()
  let hydration: Promise<void> | null = null
  const persist = (): void => {
    const snapshot = [...(hosts ?? [])].slice(-128)
    // The in-memory record still applies for this session if storage fails either way.
    void Promise.resolve()
      .then(() => io.save(snapshot))
      .catch(() => {})
  }
  const hydrate = (): Promise<void> =>
    (hydration ??= (async () => {
      try {
        const stored = await io.load()
        hosts = new Set(stored.filter((key) => typeof key === 'string' && key.length > 0))
      } catch {
        hydration = null
        return
      }
      if (pending.size > 0) {
        for (const [key, supported] of pending) {
          setMembership(hosts, key, supported)
        }
        pending.clear()
        persist()
      }
    })())
  // Why eager: the first dial after launch should already see recorded hosts.
  void hydrate()
  return {
    hydrate,
    supports: (hostPublicKeyB64) => {
      if (!hosts) {
        void hydrate()
        return pending.get(hostPublicKeyB64) ?? null
      }
      return hosts.has(hostPublicKeyB64)
    },
    record: (hostPublicKeyB64, supported) => {
      if (!hosts) {
        pending.set(hostPublicKeyB64, supported)
        void hydrate()
        return
      }
      if (hosts.has(hostPublicKeyB64) === supported) {
        return
      }
      setMembership(hosts, hostPublicKeyB64, supported)
      persist()
    }
  }
}

function setMembership(hosts: Set<string>, key: string, member: boolean): void {
  if (member) {
    hosts.add(key)
  } else {
    hosts.delete(key)
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
