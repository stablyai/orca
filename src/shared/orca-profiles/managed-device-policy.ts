import {
  DEVICE_RESTRICTIONS,
  type DeviceRestriction,
  type ManagedAgentPolicy,
  type OrcaManagedPolicyLoadState
} from './orca-managed-policy'

// Shared by the host and its Node transports; only process startup reads the OS policy.
export let currentManagedPolicy: OrcaManagedPolicyLoadState = { status: 'none' }

export let managedAgentPolicy: ManagedAgentPolicy | undefined

export function installAgentPolicy(policy: ManagedAgentPolicy | undefined): void {
  managedAgentPolicy = policy
}

export function installManagedPolicy(state: OrcaManagedPolicyLoadState): void {
  currentManagedPolicy = state
  installAgentPolicy(
    state.status === 'active'
      ? state.policy.agentPolicy
      : state.status === 'invalid'
        ? { allowedAgents: [], allowedPermissionModes: [] }
        : undefined
  )
}

function restrictionReason(key: DeviceRestriction): DeviceRestriction | 'invalid' | undefined {
  const state = currentManagedPolicy
  if (state.status !== 'active') {
    return state.status === 'invalid' ? 'invalid' : undefined
  }
  const { policy } = state
  if (policy[key]) {
    return key
  }
  if (policy.disableOrcaCloud && (key === 'disableRelay' || key === 'disableArtifactSharing')) {
    return 'disableOrcaCloud'
  }
  if (policy.disableRemoteControl && (key === 'disableMobileAccess' || key === 'disableRelay')) {
    return 'disableRemoteControl'
  }
  if (policy.disableEmbeddedBrowser && key === 'disableBrowserDataImport') {
    return 'disableEmbeddedBrowser'
  }
  return undefined
}

export function isDeviceRestricted(key: DeviceRestriction): boolean {
  return restrictionReason(key) !== undefined
}

export function assertDeviceAllows(key: DeviceRestriction): void {
  const reason = restrictionReason(key)
  if (reason) {
    throw new Error(`Blocked by device policy (${reason}).`)
  }
}

export function devicePolicyStatus(build: string | null) {
  const state = currentManagedPolicy
  const loaded = state.status === 'active' ? state.policy : state
  const source = loaded.source ?? null
  const scope =
    source === 'windows-registry' || source === 'linux-etc'
      ? (loaded.scope ?? 'machine')
      : source === 'macos-mdm'
        ? loaded.scope
        : undefined
  const effectiveRestrictions = DEVICE_RESTRICTIONS.filter(isDeviceRestricted)
  return {
    build,
    source,
    ...(scope ? { scope } : {}),
    status: state.status === 'invalid' ? 'invalid' : source ? 'valid' : 'absent',
    supportedControls: [
      ...DEVICE_RESTRICTIONS,
      'requireSignIn',
      'allowedOrgIds',
      'ssoDomainHint',
      'offlineGraceHours',
      'allowedAgents',
      'allowedPermissionModes',
      'defaultPermissionMode'
    ],
    ...(state.status === 'active'
      ? {
          requireSignIn: state.policy.requireSignIn,
          allowedOrgIds: state.policy.allowedOrgIds,
          ssoDomainHint: state.policy.ssoDomainHint,
          offlineGraceHours: state.policy.offlineGraceHours
        }
      : state.status === 'none'
        ? { requireSignIn: false }
        : {}),
    ...managedAgentPolicy,
    effectiveRestrictions,
    reasons: Object.fromEntries(effectiveRestrictions.map((key) => [key, restrictionReason(key)])),
    ...(state.status === 'invalid' ? { error: state.error } : {})
  }
}
