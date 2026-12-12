import { join } from 'node:path'
import { z } from 'zod'
import { writeSecureJsonFileWithinLimit } from '../../secure-storage/bounded-secure-json-file'
import { normalizeDirectAddress } from '../routes/direct-route-address'
import { RoutePreferencesSchema, type RoutePreferences } from '../routes/route-preferences'
import {
  readEnvironmentStore,
  readPersistedEnvironmentStore,
  writeEnvironmentStore
} from './runtime-environment-store-file'
import {
  readEnvironmentRegistryFile,
  invalidateEnvironmentStoreObservation
} from './runtime-environment-store-observation'
import { noteEnvironmentStoreWrite } from './runtime-environment-store-write-generation'
import { environmentRouteBinding } from './runtime-environment-route-binding'

const MAX_BYTES = 2 * 1024 * 1024

function readEntries(path: string): Map<string, unknown> {
  const file = readEnvironmentRegistryFile(path, MAX_BYTES)
  if (!file) {
    return new Map()
  }
  const data = z
    .object({ version: z.literal(1), entries: z.record(z.string(), z.unknown()) })
    .parse(JSON.parse(file.buffer.toString('utf8')))
  return new Map(Object.entries(data.entries))
}

function publish(path: string, entries: Map<string, unknown>): void {
  invalidateEnvironmentStoreObservation(path)
  writeSecureJsonFileWithinLimit(
    path,
    { version: 1, entries: Object.fromEntries(entries) },
    MAX_BYTES,
    { durable: true, onPublished: noteEnvironmentStoreWrite }
  )
}

export function removeEnvironmentRoutes(userDataPath: string, id: string): void {
  const path = join(userDataPath, 'orca-environment-routes.json')
  try {
    const entries = readEntries(path)
    if (entries.delete(id)) {
      publish(path, entries)
    }
  } catch {
    // Removal of the pairing already invalidated its binding, including in a newer-format file.
  }
}

/** Runs inside the store worker's serial queue. Only decode this host's entry. */
export function environmentRoutes(
  userDataPath: string,
  id: string,
  binding: string,
  update?: { expectedRevision: number; prefs: RoutePreferences; replacement?: string }
): RoutePreferences | null | 'conflict' {
  const path = join(userDataPath, 'orca-environment-routes.json')
  let entries: Map<string, unknown>
  try {
    entries = readEntries(path)
  } catch (error) {
    // Keep the original pairing usable. Never overwrite an unreadable or newer registry.
    if (!update && (error instanceof SyntaxError || error instanceof z.ZodError)) {
      return null
    }
    throw error
  }
  const entry = z.record(z.string(), z.unknown()).safeParse(entries.get(id))
  const current = RoutePreferencesSchema.safeParse(entry.data?.[binding]).data
  if (!update) {
    return current ?? null
  }
  const env = readEnvironmentStore(userDataPath).environments.find((r) => r.id === id)
  if (
    !env ||
    env.connectionDependency ||
    env.orcadDeployment ||
    env.pendingSshAccessOperation ||
    environmentRouteBinding(env) !== binding ||
    (current?.revision ?? 0) !== update.expectedRevision ||
    update.prefs.revision !== update.expectedRevision + 1
  ) {
    return 'conflict'
  }
  const prefs = RoutePreferencesSchema.parse(update.prefs)
  const { replacement } = update
  if (replacement === undefined) {
    entries.set(id, { [binding]: prefs })
    publish(path, entries)
    return prefs
  }
  if (normalizeDirectAddress(replacement) !== replacement) {
    throw new Error('Invalid replacement address')
  }
  const store = readPersistedEnvironmentStore(userDataPath)
  const persisted = store.environments.find((r) => r.id === id)
  if (!persisted || persisted.preferredEndpointId !== env.preferredEndpointId) {
    return 'conflict'
  }
  const nextBinding = environmentRouteBinding(env, replacement)
  // Keep both snapshots in the first publish. The catalog address is the commit point. The next
  // ordinary edit drops the obsolete snapshot, including after a crash on either side of it.
  entries.set(id, { ...(current ? { [binding]: current } : {}), [nextBinding]: prefs })
  publish(path, entries)
  persisted.endpoints = persisted.endpoints.map((item) =>
    item.id === env.preferredEndpointId ? { ...item, endpoint: replacement } : item
  )
  persisted.updatedAt = Date.now()
  writeEnvironmentStore(userDataPath, store)
  return prefs
}
