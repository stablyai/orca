import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { readNodeFileWithinLimit } from '../../../file-content/node-bounded-file-reader'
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
  let latched = new Set<string>()
  let persistQueue: Promise<void> = Promise.resolve()
  let mutationVersion = 0

  const hydrateFromDisk = async (): Promise<Set<string>> => {
    await persistQueue.catch(() => {})
    const versionBeforeRead = mutationVersion
    const diskHosts = await readLatchedHostsAsync(filePath)
    if (mutationVersion === versionBeforeRead) {
      for (const key of diskHosts) {
        latched.add(key)
      }
    }
    return latched
  }

  const enqueuePersist = (): void => {
    if (!filePath) {
      return
    }
    const snapshot = [...latched].slice(-MAX_LATCHED_HOSTS)
    persistQueue = persistQueue
      .catch(() => {})
      .then(async () => {
        await writeLatchedHostsAsync(filePath, snapshot)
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
    isLatched: (hostPublicKeyB64) => latched.has(hostPublicKeyB64),
    latch: (hostPublicKeyB64) => {
      if (!hostPublicKeyB64 || latched.has(hostPublicKeyB64)) {
        return
      }
      mutationVersion += 1
      latched.add(hostPublicKeyB64)
      enqueuePersist()
    },
    unlatch: (hostPublicKeyB64) => {
      if (latched.delete(hostPublicKeyB64)) {
        mutationVersion += 1
        enqueuePersist()
      }
    }
  }
}

async function writeLatchedHostsAsync(filePath: string, hosts: readonly string[]): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  let renamed = false
  try {
    await writeFile(tempPath, `${JSON.stringify({ version: 1, hosts })}\n`, {
      encoding: 'utf8',
      mode: 0o600
    })
    await rename(tempPath, filePath)
    renamed = true
  } finally {
    if (!renamed) {
      await rm(tempPath, { force: true }).catch(() => {})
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
