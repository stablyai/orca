import { readNodeFileWithinLimit } from '../../file-content/node-bounded-file-reader'
import * as featureStore from './ephemeral-vm-runtime-feature-store'
import * as mainStore from './ephemeral-vm-runtime-store'
import { ephemeralVmRuntimesVersion } from './ephemeral-vm-runtime-store-events'
import * as walStore from './ephemeral-vm-runtime-write-ahead-store'
import {
  EphemeralVmRuntimeStoreSchema,
  type EphemeralVmRuntimeRecord
} from './ephemeral-vm-runtimes'
import { isFileMissing } from '../../errors/errno-code'

const readUtf8 = (p: string, max: number) =>
  readNodeFileWithinLimit(p, max).then((r) => r.buffer.toString('utf8'))

const noPrimary = new WeakSet<readonly EphemeralVmRuntimeRecord[]>()

async function readRuntimesAsync(
  userDataPath: string
): Promise<{ runtimes: EphemeralVmRuntimeRecord[]; cacheable: boolean }> {
  const mainPath = mainStore.getEphemeralVmRuntimeStorePath(userDataPath)
  let cacheable = true
  const readSidecar = <T>(path: string, max: number, parse: (s: string) => T[]) =>
    readUtf8(path, max)
      .then(parse)
      .catch((e: unknown): T[] => {
        if (!isFileMissing(e)) {
          cacheable = false
        }
        return []
      })
  // Write-ahead first: a write moves a row to the main file before pruning it here, so none is missed.
  const writeAhead = await readSidecar(
    walStore.getEphemeralVmWriteAheadRuntimeStorePath(userDataPath),
    walStore.MAX_WRITE_AHEAD_STORE_FILE_BYTES,
    walStore.parseWriteAheadRuntimesJson
  )
  let primaryMissing = false
  let main = await readUtf8(mainPath, mainStore.MAX_EPHEMERAL_VM_RUNTIME_STORE_FILE_BYTES)
    .then((text) => EphemeralVmRuntimeStoreSchema.parse(JSON.parse(text)).runtimes)
    .catch((e: unknown): EphemeralVmRuntimeRecord[] => {
      if (isFileMissing(e)) {
        primaryMissing = true
        return []
      }
      throw mainStore.unreadableRuntimeStoreError(mainPath)
    })
  if (main.length > 0) {
    const [checkoutFeatures, beforeSuspendFeatures] = await Promise.all([
      readSidecar(
        featureStore.getEphemeralVmRuntimeFeatureStorePath(userDataPath),
        featureStore.MAX_EPHEMERAL_VM_RUNTIME_FEATURE_STORE_FILE_BYTES,
        featureStore.parseEphemeralVmRuntimeFeatureStoreJson
      ),
      readSidecar(
        featureStore.getEphemeralVmRuntimeBeforeSuspendStorePath(userDataPath),
        featureStore.MAX_EPHEMERAL_VM_RUNTIME_FEATURE_STORE_FILE_BYTES,
        featureStore.parseEphemeralVmRuntimeBeforeSuspendStoreJson
      )
    ])
    const features = featureStore.combineRuntimeFeatureEntries(
      checkoutFeatures,
      beforeSuspendFeatures
    )
    if (features.length > 0) {
      main = featureStore.restoreRuntimeFeatureList(main, features)
    }
  }
  const mainIds = new Set(main.map((entry) => entry.id))
  const snapshot = {
    cacheable,
    runtimes: [...main, ...writeAhead.filter((entry) => !mainIds.has(entry.id))].sort(
      (a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id)
    )
  }
  if (primaryMissing) {
    noPrimary.add(snapshot.runtimes)
  }
  return snapshot
}

export async function listRecipeHostRuntimes(userDataPath: string, id: string) {
  const cached = cachedByPath.get(userDataPath)?.runtimes
  if (cached && noPrimary.has(cached)) {
    cachedByPath.delete(userDataPath)
  }
  const vms = await listEphemeralVmRuntimesCachedAsync(userDataPath)
  return noPrimary.has(vms) && !vms.some((vm) => vm.runtimeEnvironmentId === id) ? undefined : vms
}

/** Uncached: another process may have changed the store. */
export async function listEphemeralVmRuntimesAsync(
  userDataPath: string,
  workspaceId?: string
): Promise<EphemeralVmRuntimeRecord[]> {
  const { runtimes } = await readRuntimesAsync(userDataPath)
  return workspaceId === undefined
    ? runtimes
    : runtimes.filter((runtime) => runtime.workspaceId === workspaceId)
}

type CacheEntry = {
  version: number
  runtimes?: readonly EphemeralVmRuntimeRecord[]
  pending?: ReturnType<typeof readRuntimesAsync>
}
const cachedByPath = new Map<string, CacheEntry>()

/** Async VM runtime store read cached per store write version and deduplicated across concurrent callers. */
export async function listEphemeralVmRuntimesCachedAsync(
  userDataPath: string
): Promise<readonly EphemeralVmRuntimeRecord[]> {
  for (;;) {
    const version = ephemeralVmRuntimesVersion()
    const existing = cachedByPath.get(userDataPath)
    if (existing?.version === version && existing.runtimes) {
      return existing.runtimes
    }
    if (existing?.version === version && existing.pending) {
      const { runtimes } = await existing.pending
      if (ephemeralVmRuntimesVersion() === version) {
        return runtimes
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
      const { runtimes, cacheable } = await pending
      if (ephemeralVmRuntimesVersion() === version) {
        if (cacheable) {
          entry.runtimes = runtimes
        }
        return runtimes
      }
    } finally {
      if (entry.pending === pending) {
        entry.pending = undefined
      }
      if (!entry.runtimes && cachedByPath.get(userDataPath) === entry) {
        cachedByPath.delete(userDataPath)
      }
    }
  }
}
