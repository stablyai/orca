import { z } from 'zod'
import { normalizeDirectAddress } from '../routes/direct-route-address'
import { RoutePreferencesSchema, type RoutePreferences } from '../routes/route-preferences'
import {
  readEnvironmentStore,
  readPersistedEnvironmentStore
} from './runtime-environment-store-file'
import { saveEnvironmentEdit } from './runtime-environment-store-operations'
import { environmentRouteBinding } from './runtime-environment-route-binding'
import { readRouteEntries, publishRouteEntries } from './runtime-environment-route-sidecar'

/** Runs inside the store worker's serial queue. Only decode this host's entry. */
export function environmentRoutes(
  userDataPath: string,
  id: string,
  binding: string,
  update?: { expectedRevision: number; prefs: RoutePreferences; replacement?: string }
): RoutePreferences | null | 'conflict' {
  let entries: Map<string, unknown>
  try {
    entries = readRouteEntries(userDataPath)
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
    publishRouteEntries(userDataPath, entries)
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
  publishRouteEntries(userDataPath, entries)
  saveEnvironmentEdit(userDataPath, store, {
    ...persisted,
    endpoints: persisted.endpoints.map((item) =>
      item.id === env.preferredEndpointId ? { ...item, endpoint: replacement } : item
    ),
    updatedAt: Date.now()
  })
  return prefs
}
