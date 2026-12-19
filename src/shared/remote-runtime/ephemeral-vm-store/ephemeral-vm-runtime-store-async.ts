import { readNodeFileWithinLimit } from '../../file-content/node-bounded-file-reader'
import {
  getEphemeralVmRuntimeFeatureStorePath,
  MAX_EPHEMERAL_VM_RUNTIME_FEATURE_STORE_FILE_BYTES,
  parseEphemeralVmRuntimeFeatureStoreJson,
  restoreRuntimeFeatureList
} from './ephemeral-vm-runtime-feature-store'
import {
  getEphemeralVmRuntimeStorePath,
  MAX_EPHEMERAL_VM_RUNTIME_STORE_FILE_BYTES
} from './ephemeral-vm-runtime-store'
import { ephemeralVmRuntimesVersion } from './ephemeral-vm-runtime-store-events'
import {
  getEphemeralVmWriteAheadRuntimeStorePath,
  MAX_WRITE_AHEAD_STORE_FILE_BYTES,
  parseWriteAheadRuntimesJson
} from './ephemeral-vm-runtime-write-ahead-store'
import {
  EphemeralVmRuntimeStoreSchema,
  type EphemeralVmRuntimeRecord
} from './ephemeral-vm-runtimes'

const readOptionalParsed = <T>(
  path: string,
  maxBytes: number,
  parse: (text: string) => T,
  fallback: T
) =>
  readNodeFileWithinLimit(path, maxBytes)
    .then((r) => parse(r.buffer.toString('utf8')))
    .catch(() => fallback)

/** Non-blocking read of the ephemeral VM runtime store, matching `listEphemeralVmRuntimes`. */
export async function listEphemeralVmRuntimesAsync(
  userDataPath: string
): Promise<EphemeralVmRuntimeRecord[]> {
  const [mainText, writeAhead] = await Promise.all([
    readNodeFileWithinLimit(
      getEphemeralVmRuntimeStorePath(userDataPath),
      MAX_EPHEMERAL_VM_RUNTIME_STORE_FILE_BYTES
    )
      .then((r) => r.buffer.toString('utf8'))
      .catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return null
        }
        throw error
      }),
    readOptionalParsed(
      getEphemeralVmWriteAheadRuntimeStorePath(userDataPath),
      MAX_WRITE_AHEAD_STORE_FILE_BYTES,
      parseWriteAheadRuntimesJson,
      []
    )
  ])
  let main: EphemeralVmRuntimeRecord[] =
    mainText !== null ? EphemeralVmRuntimeStoreSchema.parse(JSON.parse(mainText)).runtimes : []
  if (main.length > 0) {
    const features = await readOptionalParsed(
      getEphemeralVmRuntimeFeatureStorePath(userDataPath),
      MAX_EPHEMERAL_VM_RUNTIME_FEATURE_STORE_FILE_BYTES,
      parseEphemeralVmRuntimeFeatureStoreJson,
      []
    )
    if (features.length > 0) {
      main = restoreRuntimeFeatureList(main, features)
    }
  }
  const mainIds = new Set(main.map((entry) => entry.id))
  return [...main, ...writeAhead.filter((entry) => !mainIds.has(entry.id))].sort(
    (a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id)
  )
}

type CacheEntry = {
  version: number
  runtimes?: readonly EphemeralVmRuntimeRecord[]
  pending?: Promise<readonly EphemeralVmRuntimeRecord[]>
}
const cachedByPath = new Map<string, CacheEntry>()

/** Async VM runtime store read cached per store write version and deduplicated across concurrent callers. */
export async function listEphemeralVmRuntimesCachedAsync(
  userDataPath: string
): Promise<readonly EphemeralVmRuntimeRecord[]> {
  for (;;) {
    const version = ephemeralVmRuntimesVersion()
    const existing = cachedByPath.get(userDataPath)
    if (existing?.version === version) {
      if (existing.runtimes) {
        return existing.runtimes
      }
      if (existing.pending) {
        const runtimes = await existing.pending
        if (ephemeralVmRuntimesVersion() === version) {
          return runtimes
        }
        continue
      }
    }
    if (cachedByPath.size >= 8) {
      cachedByPath.clear()
    }
    const load = listEphemeralVmRuntimesAsync(userDataPath)
    const entry: CacheEntry = { version, pending: load }
    cachedByPath.set(userDataPath, entry)
    try {
      const runtimes = await load
      if (ephemeralVmRuntimesVersion() === version) {
        entry.runtimes = runtimes
        return runtimes
      }
    } catch (error) {
      if (cachedByPath.get(userDataPath) === entry) {
        cachedByPath.delete(userDataPath)
      }
      throw error
    } finally {
      if (entry.pending === load) {
        entry.pending = undefined
      }
    }
  }
}
