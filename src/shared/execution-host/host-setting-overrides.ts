import type { ExecutionHostId } from './execution-host'
import type { GlobalSettings } from '../settings/global-settings-types'

/** Limit per-host preferences to host-specific values: client-side display labels and filesystem worktree roots.
 * Remote hosts cannot reuse a local workspaceDir unchanged. */
export type HostSettingOverrides = {
  displayLabel?: string
  defaultWorktreeLocation?: string
  /** Sidebar identity color for this host; absent means "auto". */
  markColor?: string
  /** One-character override of the derived monogram. */
  monogram?: string
}

// Share host override ?? client default across UI/registry/tests.

export type HostSettingOverrideKey = keyof HostSettingOverrides

type HostSettingsSlice = Pick<GlobalSettings, 'hostSettingOverrides'>

function normalize(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

/** Returns the host's override for `key` if present and non-empty, else `undefined`. */
export function getHostSettingOverride(
  settings: HostSettingsSlice | null | undefined,
  hostId: ExecutionHostId,
  key: HostSettingOverrideKey
): string | undefined {
  return normalize(settings?.hostSettingOverrides?.[hostId]?.[key])
}

/** `host override ?? client default`. Unknown hosts and cleared overrides fall back. */
export function getEffectiveHostSetting(
  settings: HostSettingsSlice | null | undefined,
  hostId: ExecutionHostId,
  key: HostSettingOverrideKey,
  clientDefault: string
): string {
  return getHostSettingOverride(settings, hostId, key) ?? clientDefault
}

/** Return the updated override map; empty/whitespace clears instead of persisting blanks. */
export function setHostSettingOverride(
  settings: HostSettingsSlice | null | undefined,
  hostId: ExecutionHostId,
  key: HostSettingOverrideKey,
  value: string
): Partial<Record<ExecutionHostId, HostSettingOverrides>> {
  const normalized = normalize(value)
  if (normalized === undefined) {
    return clearHostSettingOverride(settings, hostId, key)
  }
  const current = settings?.hostSettingOverrides ?? {}
  // Settings writes compare by identity, so a no-op keystroke must not allocate a new map.
  if (current[hostId]?.[key] === normalized) {
    return current
  }
  return {
    ...current,
    [hostId]: { ...current[hostId], [key]: normalized }
  }
}

/** Remove a key and drop host entries with no remaining overrides. */
export function clearHostSettingOverride(
  settings: HostSettingsSlice | null | undefined,
  hostId: ExecutionHostId,
  key: HostSettingOverrideKey
): Partial<Record<ExecutionHostId, HostSettingOverrides>> {
  const current = settings?.hostSettingOverrides
  const hostOverrides = current?.[hostId]
  if (!current || !hostOverrides || !(key in hostOverrides)) {
    return current ?? {}
  }
  const { [key]: _removed, ...remaining } = hostOverrides
  const next = { ...current }
  if (Object.keys(remaining).length === 0) {
    delete next[hostId]
  } else {
    next[hostId] = remaining
  }
  return next
}

/** Drop every override for a removed host, so a reused id cannot inherit its appearance. */
export function clearHostOverrides(
  settings: HostSettingsSlice | null | undefined,
  hostId: ExecutionHostId
): Partial<Record<ExecutionHostId, HostSettingOverrides>> {
  const current = settings?.hostSettingOverrides
  if (!current?.[hostId]) {
    return current ?? {}
  }
  const next = { ...current }
  delete next[hostId]
  return next
}

const EMPTY_HOST_DISPLAY_LABEL_OVERRIDES: ReadonlyMap<ExecutionHostId, string> = new Map()

/** Builds the `displayLabel` lookup map the host registry consumes. */
export function getHostDisplayLabelOverrides(
  settings: HostSettingsSlice | null | undefined
): ReadonlyMap<ExecutionHostId, string> {
  const hostOverrides = settings?.hostSettingOverrides
  if (!hostOverrides) {
    return EMPTY_HOST_DISPLAY_LABEL_OVERRIDES
  }
  let result: Map<ExecutionHostId, string> | undefined
  // Not Object.hasOwn: this module reaches the phone page's startup scripts, held to iOS 15.1.
  for (const [hostId, override] of Object.entries(hostOverrides)) {
    const label = normalize(override?.displayLabel)
    if (label) {
      ;(result ??= new Map<ExecutionHostId, string>()).set(hostId as ExecutionHostId, label)
    }
  }
  return result ?? EMPTY_HOST_DISPLAY_LABEL_OVERRIDES
}
