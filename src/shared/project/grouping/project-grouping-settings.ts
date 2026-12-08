import { toSshExecutionHostId } from '../../execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../file-access/cross-platform-path'
import type { ProjectHostSetup } from '../project-types'

/** Whether a checkout joins its repository's project or stands as its own. */
export type ProjectGroupingMode = 'repository' | 'separate'

/** One viewer's grouping choices; absent mode keeps the same-host clone split. */
export type ProjectGroupingSettings = {
  mode?: ProjectGroupingMode
  /** Keyed by getProjectCheckoutKey. */
  overrides?: Readonly<Record<string, ProjectGroupingMode>>
}

/** Client settings: each viewer resolves groups with its own values. */
export type ProjectGroupingClientSettings = {
  /** Unset keeps the same-host clone split. */
  projectGroupingMode?: ProjectGroupingMode
  /** Keyed by getProjectCheckoutKey. */
  projectGroupingOverrides?: Record<string, ProjectGroupingMode>
  /** Folder imports into sidebar groups keep a repo's parent folder as a group even when it holds one repo; absent means off. */
  groupSingleRepoFolders?: boolean
}

let lastGroupingSettings: ProjectGroupingSettings | undefined
const overridesNonEmptyCache = new WeakMap<Readonly<Record<string, ProjectGroupingMode>>, boolean>()

function hasProjectGroupingOverrides(
  overrides: Readonly<Record<string, ProjectGroupingMode>> | undefined
): overrides is Readonly<Record<string, ProjectGroupingMode>> {
  if (!overrides) {
    return false
  }
  const cached = overridesNonEmptyCache.get(overrides)
  if (cached !== undefined) {
    return cached
  }
  let nonEmpty = false
  for (const key in overrides) {
    if (Object.hasOwn(overrides, key)) {
      nonEmpty = true
      break
    }
  }
  overridesNonEmptyCache.set(overrides, nonEmpty)
  return nonEmpty
}

/** Drop empty override maps and invalid modes once per settings object so hot lookups never scan overrides. */
export function normalizeProjectGroupingSettings(
  settings: ProjectGroupingSettings | undefined
): ProjectGroupingSettings | undefined {
  if (!settings) {
    return undefined
  }
  if (settings === lastGroupingSettings) {
    return lastGroupingSettings
  }
  const mode = isProjectGroupingMode(settings.mode) ? settings.mode : undefined
  const overrides = hasProjectGroupingOverrides(settings.overrides) ? settings.overrides : undefined
  if (mode === undefined && overrides === undefined) {
    return undefined
  }
  if (mode === settings.mode && overrides === settings.overrides) {
    return settings
  }
  return { mode, overrides }
}

/** The viewer's grouping settings, identity-stable while both values are unchanged. */
export function getProjectGroupingSettings(
  settings: ProjectGroupingClientSettings | null | undefined
): ProjectGroupingSettings | undefined {
  const mode = isProjectGroupingMode(settings?.projectGroupingMode)
    ? settings.projectGroupingMode
    : undefined
  const rawOverrides = settings?.projectGroupingOverrides
  const overrides = hasProjectGroupingOverrides(rawOverrides) ? rawOverrides : undefined
  if (mode === undefined && overrides === undefined) {
    return undefined
  }
  if (
    !lastGroupingSettings ||
    lastGroupingSettings.mode !== mode ||
    lastGroupingSettings.overrides !== overrides
  ) {
    lastGroupingSettings = { mode, overrides }
  }
  return lastGroupingSettings
}

type CheckoutKeySetup = Pick<ProjectHostSetup, 'id' | 'hostId' | 'path'> &
  Partial<Pick<ProjectHostSetup, 'connectionId' | 'executionHostId'>>

/** The SSH target, runtime environment or local host the checkout runs on. */
export function getProjectSetupExecutionSurface(setup: CheckoutKeySetup): string {
  const connectionId = setup.connectionId?.trim()
  if (connectionId) {
    return toSshExecutionHostId(connectionId)
  }
  return setup.executionHostId?.trim() || setup.hostId
}

// Why: no repo or project id, so a removed and re-added checkout keeps its override.
export function getProjectCheckoutKey(setup: CheckoutKeySetup): string {
  const path = normalizeRuntimePathForComparison(setup.path.trim())
  return `${getProjectSetupExecutionSurface(setup)}\0${path || setup.id}`
}

export function isProjectGroupingMode(value: unknown): value is ProjectGroupingMode {
  return value === 'repository' || value === 'separate'
}

/** The checkout's override, else the global mode; undefined keeps the legacy split. */
export function resolveProjectGroupingMode(
  setup: CheckoutKeySetup,
  settings: ProjectGroupingSettings | undefined
): ProjectGroupingMode | undefined {
  const overrides = settings?.overrides
  if (hasProjectGroupingOverrides(overrides)) {
    const override: unknown = overrides[getProjectCheckoutKey(setup)]
    if (isProjectGroupingMode(override)) {
      return override
    }
  }
  return isProjectGroupingMode(settings?.mode) ? settings.mode : undefined
}

/** Override keys after an SSH target id rotation, or null when none name the old target. */
export function migrateProjectGroupingOverridesSshTargetId(
  overrides: Readonly<Record<string, ProjectGroupingMode>> | undefined,
  oldTargetId: string,
  newTargetId: string
): Record<string, ProjectGroupingMode> | null {
  const oldPrefix = `${toSshExecutionHostId(oldTargetId)}\0`
  const newPrefix = `${toSshExecutionHostId(newTargetId)}\0`
  let next: Record<string, ProjectGroupingMode> | null = null
  for (const [key, mode] of Object.entries(overrides ?? {})) {
    if (!key.startsWith(oldPrefix)) {
      continue
    }
    next ??= { ...overrides }
    delete next[key]
    // An override already saved under the new target wins.
    next[`${newPrefix}${key.slice(oldPrefix.length)}`] ??= mode
  }
  return next
}
