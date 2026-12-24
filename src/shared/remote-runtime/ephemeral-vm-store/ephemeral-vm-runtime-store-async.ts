import { readNodeFileWithinLimit } from '../../file-content/node-bounded-file-reader'
import * as featureStore from './ephemeral-vm-runtime-feature-store'
import * as mainStore from './ephemeral-vm-runtime-store'
import { ephemeralVmRuntimesVersion } from './ephemeral-vm-runtime-store-events'
import * as walStore from './ephemeral-vm-runtime-write-ahead-store'
import {
  EphemeralVmRuntimeStoreSchema,
  type EphemeralVmRuntimeRecord
} from './ephemeral-vm-runtimes'

const isEnoent = (e: unknown): boolean => e instanceof Error && 'code' in e && e.code === 'ENOENT'
const readUtf8 = (p: string, max: number) =>
  readNodeFileWithinLimit(p, max).then((r) => r.buffer.toString('utf8'))

async function readRuntimesAsync(
  userDataPath: string
): Promise<{ runtimes: EphemeralVmRuntimeRecord[]; cacheable: boolean; primaryMissing: boolean }> {
  let cacheable = true
  const readSidecar = <T>(path: string, max: number, parse: (s: string) => T[]) =>
    readUtf8(path, max)
      .then(parse)
      .catch((e: unknown): T[] => {
        if (!isEnoent(e)) {
          cacheable = false
        }
        return []
      })
  const [mainText, writeAhead] = await Promise.all([
    readUtf8(
      mainStore.getEphemeralVmRuntimeStorePath(userDataPath),
      mainStore.MAX_EPHEMERAL_VM_RUNTIME_STORE_FILE_BYTES
    ).catch((e: unknown) => {
      if (isEnoent(e)) {
        return null
      }
      throw e
    }),
    readSidecar(
      walStore.getEphemeralVmWriteAheadRuntimeStorePath(userDataPath),
      walStore.MAX_WRITE_AHEAD_STORE_FILE_BYTES,
      walStore.parseWriteAheadRuntimesJson
    )
  ])
  let main: EphemeralVmRuntimeRecord[] =
    mainText !== null ? EphemeralVmRuntimeStoreSchema.parse(JSON.parse(mainText)).runtimes : []
  if (main.length > 0) {
    const features = await readSidecar(
      featureStore.getEphemeralVmRuntimeFeatureStorePath(userDataPath),
      featureStore.MAX_EPHEMERAL_VM_RUNTIME_FEATURE_STORE_FILE_BYTES,
      featureStore.parseEphemeralVmRuntimeFeatureStoreJson
    )
    if (features.length > 0) {
      main = featureStore.restoreRuntimeFeatureList(main, features)
    }
  }
  const mainIds = new Set(main.map((entry) => entry.id))
  return {
    cacheable,
    primaryMissing: mainText === null,
    runtimes: [...main, ...writeAhead.filter((entry) => !mainIds.has(entry.id))].sort(
      (a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id)
    )
  }
}

/** Capture owners before a destructive request. Another process may have changed the store. */
export async function listWorkspaceVmRuntimes(
  userDataPath: string,
  workspaceId: string
): Promise<EphemeralVmRuntimeRecord[]> {
  const { runtimes } = await readRuntimesAsync(userDataPath)
  return runtimes.filter((runtime) => runtime.workspaceId === workspaceId)
}

type CacheEntry = {
  version: number
  snapshot?: Awaited<ReturnType<typeof readRuntimesAsync>>
  pending?: ReturnType<typeof readRuntimesAsync>
}
const cachedByPath = new Map<string, CacheEntry>()

export async function listEphemeralVmRuntimesCachedAsync(
  userDataPath: string
): Promise<readonly EphemeralVmRuntimeRecord[]> {
  return (await readCachedEphemeralVmRuntimeStore(userDataPath)).runtimes
}

/** Async VM runtime store read cached per store write version and deduplicated across concurrent callers. */
export async function readCachedEphemeralVmRuntimeStore(
  userDataPath: string
): Promise<{ runtimes: readonly EphemeralVmRuntimeRecord[]; primaryMissing: boolean }> {
  for (;;) {
    const version = ephemeralVmRuntimesVersion()
    const existing = cachedByPath.get(userDataPath)
    if (existing?.version === version && existing.snapshot) {
      return existing.snapshot
    }
    if (existing?.version === version && existing.pending) {
      const snapshot = await existing.pending
      if (ephemeralVmRuntimesVersion() === version) {
        return snapshot
      }
      continue
    }
    if (cachedByPath.size >= 8) {
      cachedByPath.clear()
    }
    const pending = readRuntimesAsync(userDataPath)
    const entry: CacheEntry = { version, pending }
    cachedByPath.set(userDataPath, entry)
    try {
      const snapshot = await pending
      if (ephemeralVmRuntimesVersion() === version) {
        if (snapshot.cacheable) {
          entry.snapshot = snapshot
        }
        return snapshot
      }
    } finally {
      if (entry.pending === pending) {
        entry.pending = undefined
      }
      if (!entry.snapshot && cachedByPath.get(userDataPath) === entry) {
        cachedByPath.delete(userDataPath)
      }
    }
  }
}
