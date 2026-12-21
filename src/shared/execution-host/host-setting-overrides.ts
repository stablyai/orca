import type { ExecutionHostId } from './execution-host'
import type { GlobalSettings } from '../settings/global-settings-types'
import type { PredictiveEchoMode } from '../terminal/predictive-echo/contracts'
import { parsePredictiveEchoMode } from '../terminal/predictive-echo/settings'

/** Limit per-host preferences to host-specific values: client-side display labels, filesystem worktree roots,
 * and remote-terminal input prediction overrides. */
export type HostSettingOverrides = {
  displayLabel?: string
  defaultWorktreeLocation?: string
  terminalRemotePredictiveEcho?: PredictiveEchoMode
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
  key: 'terminalRemotePredictiveEcho'
): PredictiveEchoMode | undefined
export function getHostSettingOverride(
  settings: HostSettingsSlice | null | undefined,
  hostId: ExecutionHostId,
  key: 'displayLabel' | 'defaultWorktreeLocation'
): string | undefined
export function getHostSettingOverride(
  settings: HostSettingsSlice | null | undefined,
  hostId: ExecutionHostId,
  key: HostSettingOverrideKey
): string | undefined {
  const entry = settings?.hostSettingOverrides?.[hostId]
  if (!entry) {
    return undefined
  }
  if (key === 'terminalRemotePredictiveEcho') {
    return parsePredictiveEchoMode(entry.terminalRemotePredictiveEcho)
  }
  return normalize(entry[key])
}

/** `host override ?? client default`. Unknown hosts and cleared overrides fall back. */
export function getEffectiveHostSetting(
  settings: HostSettingsSlice | null | undefined,
  hostId: ExecutionHostId,
  key: 'terminalRemotePredictiveEcho',
  clientDefault: PredictiveEchoMode
): PredictiveEchoMode
export function getEffectiveHostSetting(
  settings: HostSettingsSlice | null | undefined,
  hostId: ExecutionHostId,
  key: 'displayLabel' | 'defaultWorktreeLocation',
  clientDefault: string
): string
export function getEffectiveHostSetting(
  settings: HostSettingsSlice | null | undefined,
  hostId: ExecutionHostId,
  key: HostSettingOverrideKey,
  clientDefault: string
): string {
  if (key === 'terminalRemotePredictiveEcho') {
    return getHostSettingOverride(settings, hostId, key) ?? clientDefault
  }
  return getHostSettingOverride(settings, hostId, key) ?? clientDefault
}

/** Return the updated override map; empty/whitespace clears instead of persisting blanks. */
export function setHostSettingOverride<K extends HostSettingOverrideKey>(
  settings: HostSettingsSlice | null | undefined,
  hostId: ExecutionHostId,
  key: K,
  value: NonNullable<HostSettingOverrides[K]> | ''
): Partial<Record<ExecutionHostId, HostSettingOverrides>> {
  const normalized =
    key === 'terminalRemotePredictiveEcho' ? parsePredictiveEchoMode(value) : normalize(value)
  if (normalized === undefined) {
    return clearHostSettingOverride(settings, hostId, key)
  }
  const current = settings?.hostSettingOverrides ?? {}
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

let hostSettingOverridesWriteQueue: Promise<void> = Promise.resolve()

/** Serialize full-map hostSettingOverrides writes so overlapping writers read fresh state. */
export function enqueueHostSettingOverridesWrite<T>(work: () => Promise<T>): Promise<T> {
  const run = hostSettingOverridesWriteQueue.then(work, work)
  hostSettingOverridesWriteQueue = run.then(
    () => undefined,
    () => undefined
  )
  return run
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
