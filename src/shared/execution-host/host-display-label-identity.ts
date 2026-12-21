import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from './execution-host'
import {
  clearHostSettingOverride,
  getHostSettingOverride,
  setHostSettingOverride,
  type HostSettingOverrides
} from './host-setting-overrides'
import {
  getManagedOrcadSshTargetId,
  type ManagedOrcadEnvironmentSummary
} from './managed-orcad-execution-host'
import type { GlobalSettings } from '../settings/global-settings-types'

type OverridesSlice = Pick<GlobalSettings, 'hostSettingOverrides'>
type OverridesMap = Partial<Record<ExecutionHostId, HostSettingOverrides>>

export type HostDisplayLabelIdentity = {
  canonicalHostId: ExecutionHostId
  legacyRuntimeHostIds: readonly ExecutionHostId[]
}

export type HostDisplayLabelIdentityContext = {
  runtimeEnvironments?: readonly ManagedOrcadEnvironmentSummary[]
  sshTargetIds?: { has: (targetId: string) => boolean } | ReadonlySet<string>
  getEnvironmentById?: (environmentId: string) => ManagedOrcadEnvironmentSummary | undefined
  getEnvironmentByManagedSshTargetId?: (
    sshTargetId: string
  ) => ManagedOrcadEnvironmentSummary | undefined
}

// Managed twins key on ssh:<targetId> and fall back to runtime:<envId>; orphans keep runtime:<envId>.
export function resolveHostDisplayLabelIdentity(
  hostId: ExecutionHostId,
  context: HostDisplayLabelIdentityContext = {}
): HostDisplayLabelIdentity {
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'runtime') {
    const environment = context.getEnvironmentById
      ? context.getEnvironmentById(parsed.environmentId)
      : context.runtimeEnvironments?.find((entry) => entry.id === parsed.environmentId)
    const managedSshTargetId = environment ? getManagedOrcadSshTargetId(environment) : null
    if (managedSshTargetId && context.sshTargetIds?.has(managedSshTargetId)) {
      return {
        canonicalHostId: toSshExecutionHostId(managedSshTargetId),
        legacyRuntimeHostIds: [hostId]
      }
    }
    return { canonicalHostId: hostId, legacyRuntimeHostIds: [] }
  }
  if (parsed?.kind === 'ssh') {
    const legacyRuntimeHostIds: ExecutionHostId[] = []
    if (context.getEnvironmentByManagedSshTargetId) {
      const env = context.getEnvironmentByManagedSshTargetId(parsed.targetId)
      if (env) {
        legacyRuntimeHostIds.push(toRuntimeExecutionHostId(env.id))
      }
    } else if (context.runtimeEnvironments) {
      for (const env of context.runtimeEnvironments) {
        if (getManagedOrcadSshTargetId(env) === parsed.targetId) {
          legacyRuntimeHostIds.push(toRuntimeExecutionHostId(env.id))
        }
      }
    }
    return { canonicalHostId: hostId, legacyRuntimeHostIds }
  }
  return { canonicalHostId: hostId, legacyRuntimeHostIds: [] }
}

export function resolveHostDisplayLabelOverride(
  settings: OverridesSlice | null | undefined,
  identity: HostDisplayLabelIdentity
): string | undefined {
  return (
    getHostSettingOverride(settings, identity.canonicalHostId, 'displayLabel') ??
    identity.legacyRuntimeHostIds
      .map((id) => getHostSettingOverride(settings, id, 'displayLabel'))
      .find(Boolean)
  )
}

export function applyResolvedHostRename(
  settings: OverridesSlice | null | undefined,
  identity: HostDisplayLabelIdentity,
  nextLabel: string
): { nextOverrides: OverridesMap; changed: boolean } {
  const existing = getHostSettingOverride(settings, identity.canonicalHostId, 'displayLabel') ?? ''
  const hasLegacy = identity.legacyRuntimeHostIds.some(
    (id) => getHostSettingOverride(settings, id, 'displayLabel') !== undefined
  )
  if (existing === nextLabel.trim() && !hasLegacy) {
    return { nextOverrides: settings?.hostSettingOverrides ?? {}, changed: false }
  }
  let next = setHostSettingOverride(settings, identity.canonicalHostId, 'displayLabel', nextLabel)
  for (const id of identity.legacyRuntimeHostIds) {
    next = clearHostSettingOverride({ hostSettingOverrides: next }, id, 'displayLabel')
  }
  return { nextOverrides: next, changed: true }
}
