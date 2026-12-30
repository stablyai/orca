import { randomBytes } from 'node:crypto'
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readNodeFileSyncWithinLimit } from '../../../file-content/node-bounded-file-reader'
import { writeSecureJsonFile } from '../../../secure-storage/secure-file'
import * as pathMeta from '../../../secure-storage/secure-path-metadata-snapshot'
import type { PairedE2EEV2LatchStore } from '../paired-e2ee-framing-policy'

export type NodeE2EEV2HostLatchStore = PairedE2EEV2LatchStore & {
  /** Only after the host itself, over a channel keyed to its pinned key, shows it predates v2 token auth. */
  unlatch: (hostPublicKeyB64: string) => void
}

export const REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME = 'remote-runtime-e2ee-v2-hosts.json'
const MAX_LATCHED_HOSTS = 512
const MAX_FILE_BYTES = 64 * 1024
const MAX_HOST_KEY_LENGTH = 128
const STALE_LOCK_MS = 10_000

let configured: { userDataPath: string | null; store: NodeE2EEV2HostLatchStore } | null = null
const stopStore = new WeakMap<NodeE2EEV2HostLatchStore, () => void>()

/** Persist v2-capable hosts in this profile; the desktop app and the CLI share it. */
export function configureRemoteRuntimeE2EEV2HostLatch(userDataPath: string | null): void {
  if (configured?.userDataPath === userDataPath) {
    return
  }
  void (configured && stopStore.get(configured.store)?.())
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
  let cachedMeta: pathMeta.HardenedPathCacheEntry | 'missing' | null = null
  const pending = new Map<string, 'add' | 'delete'>()
  let [timer, retries]: [ReturnType<typeof setTimeout> | null, number] = [null, 0]

  const load = (force = false): Set<string> => {
    const current = latched ?? new Set<string>()
    const meta = filePath ? pathMeta.getHardenedPathCacheEntry(filePath, false) : null
    const c = cachedMeta
    const same = meta
      ? c !== null && c !== 'missing' && pathMeta.hardenedPathCacheEntriesMatch(meta, c)
      : c === 'missing'
    if (filePath && (force || !latched || !same)) {
      const read = meta ? readLatchedHosts(filePath) : 'missing'
      if (read !== 'error') {
        if (read !== 'missing') {
          read.forEach((k) => pending.get(k) !== 'delete' && current.add(k))
        }
        cachedMeta = read === 'missing' ? 'missing' : meta
      }
    }
    latched = current
    return current
  }
  const flush = (): void => {
    clearTimeout(timer ?? undefined)
    timer = null
    if (!filePath || !pending.size) {
      retries = 0
      return
    }
    const batch = new Map(pending)
    withLatchLock(filePath, () => {
      const read = readLatchedHosts(filePath)
      if (read === 'error') {
        return
      }
      const disk = new Set(read === 'missing' ? [] : read)
      disk.forEach(
        (k) => batch.get(k) !== 'delete' && pending.get(k) !== 'delete' && latched?.add(k)
      )
      let changed = false
      batch.forEach((op, k) => {
        changed = (op === 'add' ? !disk.has(k) && Boolean(disk.add(k)) : disk.delete(k)) || changed
      })
      if (changed) {
        const hosts = [...disk].slice(-MAX_LATCHED_HOSTS)
        const sz = () => Buffer.byteLength(JSON.stringify({ version: 1, hosts }, null, 2))
        while (hosts.length && sz() > MAX_FILE_BYTES) {
          hosts.shift()
        }
        writeSecureJsonFile(filePath, { version: 1, hosts })
      }
      cachedMeta = pathMeta.getHardenedPathCacheEntry(filePath, false) ?? 'missing'
      batch.forEach((op, k) => pending.get(k) === op && pending.delete(k))
    })
    if (!pending.size) {
      retries = 0
    } else if (!timer && retries < 20) {
      timer = setTimeout(() => ((timer = null), flush()), Math.min(1_000, 25 * 2 ** retries++))
      timer.unref?.()
    } else if (!timer) {
      console.warn('[remote-runtime] Timed out saving the E2EE v2 host list.')
    }
  }
  const queue = (key: string, op: 'add' | 'delete'): void => {
    if (filePath) {
      pending.set(key, op)
      retries = 0
      flush()
    }
  }
  const store: NodeE2EEV2HostLatchStore = {
    // Why re-read: the other process (desktop or CLI) may have latched the host since.
    hydrate: async () => {
      load()
    },
    // Why never null: the file read is synchronous, so the answer is always known.
    isLatched: (hostPublicKeyB64) => (latched ?? load()).has(hostPublicKeyB64),
    latch: (hostPublicKeyB64) => {
      const current = latched ?? load()
      if (!hostPublicKeyB64 || current.has(hostPublicKeyB64)) {
        void (hostPublicKeyB64 && filePath && pending.size && !timer && ((retries = 0), flush()))
        return
      }
      current.add(hostPublicKeyB64)
      queue(hostPublicKeyB64, 'add')
    },
    unlatch: (hostPublicKeyB64) => {
      const current = load(true)
      if (current.delete(hostPublicKeyB64)) {
        queue(hostPublicKeyB64, 'delete')
      }
    }
  }
  stopStore.set(store, () => (clearTimeout(timer ?? undefined), (timer = null), pending.clear()))
  return store
}

function withLatchLock(filePath: string, run: () => void): void {
  const lockPath = `${filePath}.lock`
  const tok = () => `${process.pid}:${randomBytes(8).toString('hex')}`
  const token = tok()
  const stale = (p: string, m = pathMeta.getHardenedPathCacheEntry(p, false)) =>
    m !== null && Date.now() - m.mtimeMs > STALE_LOCK_MS
  const ownerOf = (p: string): string | null => {
    try {
      return readNodeFileSyncWithinLimit(p, 128).buffer.toString('utf8')
    } catch {
      return null
    }
  }
  const unlink = (p: string, exp?: string, partial = false): boolean => {
    const own = exp === undefined ? undefined : ownerOf(p)
    if (
      exp !== undefined &&
      own !== exp &&
      !(partial && typeof own === 'string' && exp.startsWith(own))
    ) {
      return false
    }
    try {
      unlinkSync(p)
      return true
    } catch (error) {
      void (
        errCode(error) !== 'ENOENT' && console.warn('[remote-runtime] Lock unlink failed:', error)
      )
      return false
    }
  }
  const create = (p: string, value: string, retried = false): boolean => {
    try {
      writeFileSync(p, value, { flag: 'wx', mode: 0o600 })
      return true
    } catch (error) {
      const code = errCode(error)
      if (code === 'ENOENT' && !retried) {
        mkdirSync(dirname(p), { recursive: true, mode: 0o700 })
        return create(p, value, true)
      }
      if (code === 'EEXIST') {
        return false
      }
      unlink(p, value, true)
      throw error
    }
  }
  let acquired = false
  try {
    acquired = create(lockPath, token)
    if (!acquired && stale(lockPath)) {
      const [seen, rp, rt] = [ownerOf(lockPath), `${lockPath}.reclaim`, tok()]
      if (create(rp, rt) || (stale(rp) && unlink(rp) && create(rp, rt))) {
        try {
          const same = stale(lockPath) && (seen === null || ownerOf(lockPath) === seen)
          acquired = same && unlink(lockPath) && create(lockPath, token)
        } finally {
          unlink(rp, rt)
        }
      }
    }
    void (acquired && run())
  } catch (error) {
    console.warn('[remote-runtime] Could not save the E2EE v2 host list:', error)
  } finally {
    void (acquired && unlink(lockPath, token))
  }
}

function readLatchedHosts(filePath: string): string[] | 'missing' | 'error' {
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
      : (console.warn('[remote-runtime] Invalid E2EE v2 host latch file format.'), 'error')
  } catch (error) {
    if (errCode(error) === 'ENOENT') {
      return 'missing'
    }
    console.warn('[remote-runtime] Could not read the E2EE v2 host list:', error)
    return 'error'
  }
}

const errCode = (e: unknown): unknown =>
  typeof e === 'object' && e !== null && 'code' in e ? e.code : null
