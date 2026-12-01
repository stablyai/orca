import { join } from 'node:path'
import { readNodeFileWithinLimit } from '../../../file-content/node-bounded-file-reader'
import { writeSecureFileAsync } from '../../../secure-storage/secure-file'
import type { PairedE2EEV2LatchStore } from '../paired-e2ee-framing-policy'

export type NodeE2EEV2HostLatchStore = PairedE2EEV2LatchStore & {
  /** Only after the host itself, over a channel keyed to its pinned key, shows it predates v2 token auth. */
  unlatch: (hostPublicKeyB64: string) => void
}

export const REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME = 'remote-runtime-e2ee-v2-hosts.json'
const MAX_LATCHED_HOSTS = 512
const MAX_FILE_BYTES = 64 * 1024
const MAX_HOST_KEY_LENGTH = 128

let configured: { userDataPath: string | null; store: NodeE2EEV2HostLatchStore } | null = null

/** Persist v2-capable hosts in this profile; the desktop app and the CLI share it. */
export function configureRemoteRuntimeE2EEV2HostLatch(userDataPath: string | null): void {
  if (configured?.userDataPath === userDataPath) {
    return
  }
  configured = {
    userDataPath,
    store: createNodeE2EEV2HostLatchStore(
      userDataPath ? join(userDataPath, REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME) : null
    )
  }
}

/** Unconfigured processes (tests, tools) keep the latch in memory. */
export function remoteRuntimeE2EEV2HostLatchStore(): NodeE2EEV2HostLatchStore {
  configured ??= { userDataPath: null, store: createNodeE2EEV2HostLatchStore(null) }
  return configured.store
}

/**
 * Hosts (by pinned public key) this profile has authenticated with E2EE v2. Shared by the desktop
 * app and the CLI through the profile directory; a null path keeps the latch in memory only.
 */
export function createNodeE2EEV2HostLatchStore(filePath: string | null): NodeE2EEV2HostLatchStore {
  const latched = new Set<string>()
  const pendingLatches = new Set<string>()
  const pendingUnlatches = new Set<string>()
  let hydrated = !filePath
  let persistQueue: Promise<void> = Promise.resolve()

  const hydrateFromDisk = async (): Promise<Set<string>> => {
    await persistQueue.catch(() => {})
    const diskHosts = await readLatchedHostsAsync(filePath)
    for (const key of diskHosts) {
      if (!pendingUnlatches.has(key)) {
        latched.add(key)
      }
    }
    for (const key of pendingLatches) {
      latched.add(key)
    }
    hydrated = true
    return latched
  }

  const enqueuePersist = (): void => {
    if (!filePath) {
      return
    }
    persistQueue = persistQueue
      .catch(() => {})
      .then(async () => {
        if (pendingLatches.size === 0 && pendingUnlatches.size === 0) {
          return
        }
        const added = new Set(pendingLatches)
        const removed = new Set(pendingUnlatches)
        pendingLatches.clear()
        pendingUnlatches.clear()
        const diskHosts = await readLatchedHostsAsync(filePath)
        const merged = new Set(diskHosts)
        for (const key of removed) {
          merged.delete(key)
        }
        for (const key of added) {
          merged.add(key)
        }
        for (const key of merged) {
          if (!pendingUnlatches.has(key)) {
            latched.add(key)
          }
        }
        hydrated = true
        const hosts = [...merged].slice(-MAX_LATCHED_HOSTS)
        await writeSecureFileAsync(filePath, `${JSON.stringify({ version: 1, hosts })}\n`)
      })
      .catch((error) => {
        // The in-memory latch still applies for this process.
        console.warn('[remote-runtime] Could not save the E2EE v2 host list:', error)
      })
  }

  if (filePath) {
    void hydrateFromDisk()
  }

  return {
    // Why re-read: the other process (desktop or CLI) may have latched the host since.
    hydrate: async () => {
      await hydrateFromDisk()
    },
    isLatched: (hostPublicKeyB64) => {
      if (latched.has(hostPublicKeyB64)) {
        return true
      }
      if (!hydrated) {
        return pendingUnlatches.has(hostPublicKeyB64) ? false : null
      }
      return false
    },
    latch: (hostPublicKeyB64) => {
      if (!hostPublicKeyB64) {
        return
      }
      pendingUnlatches.delete(hostPublicKeyB64)
      if (hydrated && latched.has(hostPublicKeyB64)) {
        return
      }
      latched.add(hostPublicKeyB64)
      pendingLatches.add(hostPublicKeyB64)
      enqueuePersist()
    },
    unlatch: (hostPublicKeyB64) => {
      if (!hostPublicKeyB64) {
        return
      }
      const deleted = latched.delete(hostPublicKeyB64)
      pendingLatches.delete(hostPublicKeyB64)
      if (hydrated && !deleted) {
        return
      }
      pendingUnlatches.add(hostPublicKeyB64)
      enqueuePersist()
    }
  }
}

async function readLatchedHostsAsync(filePath: string | null): Promise<string[]> {
  if (!filePath) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(
      (await readNodeFileWithinLimit(filePath, MAX_FILE_BYTES)).buffer.toString('utf8')
    )
    const hosts =
      typeof parsed === 'object' && parsed !== null && 'hosts' in parsed ? parsed.hosts : null
    return Array.isArray(hosts)
      ? hosts.filter(
          (key): key is string =>
            typeof key === 'string' && key.length > 0 && key.length <= MAX_HOST_KEY_LENGTH
        )
      : []
  } catch {
    // Why empty: an unreadable list must not cut off hosts that never spoke v2.
    return []
  }
}
