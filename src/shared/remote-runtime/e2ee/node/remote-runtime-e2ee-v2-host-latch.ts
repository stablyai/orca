import { closeSync, mkdirSync, openSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readNodeFileSyncWithinLimit } from '../../../file-content/node-bounded-file-reader'
import { writeSecureJsonFile } from '../../../secure-storage/secure-file'
import {
  getHardenedPathCacheEntry,
  hardenedPathCacheEntriesMatch,
  type HardenedPathCacheEntry
} from '../../../secure-storage/secure-path-metadata-snapshot'
import type { PairedE2EEV2LatchStore } from '../paired-e2ee-framing-policy'

export type NodeE2EEV2HostLatchStore = PairedE2EEV2LatchStore & {
  /** Only after the host itself, over a channel keyed to its pinned key, shows it predates v2 token auth. */
  unlatch: (hostPublicKeyB64: string) => void
}

export const REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME = 'remote-runtime-e2ee-v2-hosts.json'
const MAX_LATCHED_HOSTS = 512
const MAX_FILE_BYTES = 64 * 1024
const MAX_HOST_KEY_LENGTH = 128
const LOCK_SLEEP = new Int32Array(new SharedArrayBuffer(4))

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
  let latched: Set<string> | null = null
  let cachedMeta: HardenedPathCacheEntry | 'missing' | null = null
  const load = (force = false): Set<string> => {
    const current = latched ?? new Set<string>()
    const meta = filePath ? getHardenedPathCacheEntry(filePath, false) : null
    const same =
      meta === null
        ? cachedMeta === 'missing'
        : cachedMeta !== null &&
          cachedMeta !== 'missing' &&
          hardenedPathCacheEntriesMatch(meta, cachedMeta)
    if (filePath && (force || latched === null || !same)) {
      if (meta) {
        readLatchedHosts(filePath).forEach((key) => current.add(key))
      }
      cachedMeta = meta ?? 'missing'
    }
    latched = current
    return current
  }
  return {
    // Why re-read: the other process (desktop or CLI) may have latched the host since.
    hydrate: async () => {
      load()
    },
    // Why never null: the file read is synchronous, so the answer is always known.
    isLatched: (hostPublicKeyB64) => (latched ?? load()).has(hostPublicKeyB64),
    latch: (hostPublicKeyB64) => {
      const current = latched ?? load()
      if (!hostPublicKeyB64 || current.has(hostPublicKeyB64)) {
        return
      }
      current.add(hostPublicKeyB64)
      cachedMeta = persist(filePath, 'latch', hostPublicKeyB64, latched) ?? cachedMeta
    },
    unlatch: (hostPublicKeyB64) => {
      const current = load(true)
      if (current.delete(hostPublicKeyB64)) {
        cachedMeta = persist(filePath, 'unlatch', hostPublicKeyB64, latched) ?? cachedMeta
      }
    }
  }
}

function persist(
  filePath: string | null,
  kind: 'latch' | 'unlatch',
  key: string,
  inMemory: Set<string> | null
): HardenedPathCacheEntry | 'missing' | null {
  if (!filePath) {
    return null
  }
  try {
    return withLatchFileLock(filePath, () => {
      const disk = new Set(readLatchedHosts(filePath))
      disk.forEach(
        (existing) => (kind !== 'unlatch' || existing !== key) && inMemory?.add(existing)
      )
      if (kind === 'latch' ? !disk.has(key) && Boolean(disk.add(key)) : disk.delete(key)) {
        writeSecureJsonFile(filePath, { version: 1, hosts: [...disk].slice(-MAX_LATCHED_HOSTS) })
      }
      return getHardenedPathCacheEntry(filePath, false) ?? 'missing'
    })
  } catch (error) {
    // The in-memory latch still applies for this process.
    console.warn('[remote-runtime] Could not save the E2EE v2 host list:', error)
    return null
  }
}

function withLatchFileLock<T>(filePath: string, run: () => T): T {
  const lockPath = `${filePath}.lock`
  let createdDir = false
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      closeSync(openSync(lockPath, 'wx', 0o600))
      try {
        return run()
      } finally {
        tryUnlink(lockPath)
      }
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? error.code : null
      if (code === 'ENOENT' && !createdDir) {
        createdDir = true
        mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 })
      } else if (code !== 'EEXIST') {
        throw error
      } else {
        const meta = getHardenedPathCacheEntry(lockPath, false)
        if (meta && Date.now() - meta.mtimeMs > 10_000) {
          tryUnlink(lockPath)
        } else {
          Atomics.wait(LOCK_SLEEP, 0, 0, 10)
        }
      }
    }
  }
  throw new Error(`Timed out waiting for E2EE v2 host latch lock: ${lockPath}`)
}

function tryUnlink(filePath: string): void {
  try {
    unlinkSync(filePath)
  } catch {
    // ENOENT means another waiter already reclaimed a stale lock.
  }
}

function readLatchedHosts(filePath: string): string[] {
  try {
    const parsed: unknown = JSON.parse(
      readNodeFileSyncWithinLimit(filePath, MAX_FILE_BYTES).buffer.toString('utf8')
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
