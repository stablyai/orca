/** Diagnostic callers opt in; operational restore and management remain independent. */
export type ResourceViewAdmission = { resourceManagerView: true }

/** The status bar's Orca figure asking for a refresh: may be served from a recent snapshot, adds no history point. */
export type StatusBarMemoryRefresh = { statusBarRefresh: true }

export type MemoryAdmissionKind = 'operational' | 'resource-view' | 'status-bar' | 'invalid'

/**
 * Classifies a memory snapshot request before any routing. Only an omitted admission is operational
 * (unflagged callers). A request that carries a flag must carry exactly one, set to true; anything
 * else that names a flag, or that isn't an object at all, is invalid and never reaches a sweep.
 */
export function classifyMemoryAdmission(value: unknown): MemoryAdmissionKind {
  if (value === undefined) {
    return 'operational'
  }
  if (typeof value !== 'object' || value === null) {
    return 'invalid'
  }
  const statusBar = 'statusBarRefresh' in value
  const resourceView = 'resourceManagerView' in value
  if (statusBar === resourceView || Object.keys(value).length !== 1) {
    return 'invalid'
  }
  if (statusBar) {
    return 'statusBarRefresh' in value && value.statusBarRefresh === true ? 'status-bar' : 'invalid'
  }
  return 'resourceManagerView' in value && value.resourceManagerView === true
    ? 'resource-view'
    : 'invalid'
}

export function isResourceViewInactive(error: unknown): boolean {
  return String(error).includes('view_not_visible')
}

/** The daemon answered, but a terminal started or exited mid-read (the resolver's 'stale inventory'). */
export function isOutdatedSessionListing(error: unknown): boolean {
  return String(error).includes('stale inventory')
}
