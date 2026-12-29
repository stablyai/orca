import type { SshTarget, SshTargetOwner } from './ssh-types'

/** The runtime id phase-3 builds wrote into `owner` before the fence moved to `orcadFence`. */
const LEGACY_MANAGED_ORCAD_RUNTIME_ID_PREFIX = 'managed-orcad:'

/** The managed Orca server this host serves, or null for a direct SSH host. */
export function getManagedOrcadFenceEnvironmentId(
  target: Pick<SshTarget, 'orcadFence'> | undefined
): string | null {
  return target?.orcadFence?.environmentId || null
}

/** Managed hosts cannot serve direct relays unless older retained projects still require their previous relay. */
export function allowsDirectSshRelay(
  target: Pick<SshTarget, 'orcadFence' | 'orcadProvisioning'>
): boolean {
  if (target.orcadProvisioning) {
    return false
  }
  return !target.orcadFence || Boolean(target.orcadFence.sourceChangedAt)
}

/** Every server id a managed-host claim names: its fence and any unfinished setup. */
export function getManagedOrcadClaimEnvironmentIds(
  target: Pick<SshTarget, 'orcadFence' | 'orcadProvisioning'>
): string[] {
  return [target.orcadFence?.environmentId, target.orcadProvisioning?.requestId].filter(
    (id): id is string => id !== undefined
  )
}

/** Reads a legacy `owner` fence, only to migrate it to `orcadFence` on load. */
export function getLegacyManagedOrcadOwnerEnvironmentId(
  owner: SshTargetOwner | undefined
): string | null {
  if (!owner?.runtimeId.startsWith(LEGACY_MANAGED_ORCAD_RUNTIME_ID_PREFIX)) {
    return null
  }
  return owner.runtimeId.slice(LEGACY_MANAGED_ORCAD_RUNTIME_ID_PREFIX.length) || null
}

export function isEphemeralRuntimeSshOwner(owner: SshTargetOwner | undefined): boolean {
  return (
    owner?.type === 'on-demand-runtime' && getLegacyManagedOrcadOwnerEnvironmentId(owner) === null
  )
}

/** Every VM a recipe makes shares its label, so the runtime id keeps their server names unique. */
export function managedOrcadServerName(target: Pick<SshTarget, 'label' | 'owner'>): string {
  const runtimeId = isEphemeralRuntimeSshOwner(target.owner) ? target.owner?.runtimeId : undefined
  return runtimeId ? `${target.label} VM ${runtimeId.slice(-8)}` : target.label
}

/** Refusal for a new desktop automation on a host whose managed Orca server owns its automations. */
export function moveProjectToManagedHostFirst(host: string): string {
  return `Move this project to ${host} first.`
}
