/** Diagnostic callers opt in; operational restore and management remain independent. */
export type ResourceViewAdmission = { resourceManagerView: true }

/** The status bar's Orca figure asking for a refresh: may be served from a recent snapshot, adds no history point. */
export type StatusBarMemoryRefresh = { statusBarRefresh: true }

/** Both flags at once has no defined meaning, so it is refused rather than guessed. */
export function isConflictingMemoryAdmission(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    'statusBarRefresh' in value &&
    'resourceManagerView' in value
  )
}

export function isStatusBarMemoryRefresh(value: unknown): value is StatusBarMemoryRefresh {
  return (
    typeof value === 'object' &&
    value !== null &&
    'statusBarRefresh' in value &&
    value.statusBarRefresh === true
  )
}

export function isResourceViewInactive(error: unknown): boolean {
  return String(error).includes('view_not_visible')
}

/** The daemon answered, but a terminal started or exited mid-read (the resolver's 'stale inventory'). */
export function isOutdatedSessionListing(error: unknown): boolean {
  return String(error).includes('stale inventory')
}
