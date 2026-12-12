import { join } from 'node:path'
import {
  readEnvironmentSidecarEntries,
  writeEnvironmentSidecarEntries
} from './runtime-environment-sidecar'

const MAX_BYTES = 2 * 1024 * 1024

export function readRouteEntries(userDataPath: string): Map<string, unknown> {
  const entries = readEnvironmentSidecarEntries(
    join(userDataPath, 'orca-environment-routes.json'),
    MAX_BYTES
  )
  return new Map(Object.entries(entries))
}

export function publishRouteEntries(userDataPath: string, entries: Map<string, unknown>): void {
  writeEnvironmentSidecarEntries(
    join(userDataPath, 'orca-environment-routes.json'),
    MAX_BYTES,
    Object.fromEntries(entries)
  )
}

export function removeEnvironmentRoutes(userDataPath: string, id: string): void {
  try {
    const entries = readRouteEntries(userDataPath)
    if (entries.delete(id)) {
      publishRouteEntries(userDataPath, entries)
    }
  } catch {
    // Removal already invalidated the pairing's binding, including in a newer-format file.
  }
}
