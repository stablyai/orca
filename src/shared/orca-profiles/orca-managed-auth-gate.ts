import type { OrcaCloudCapabilities } from './orca-cloud-capabilities'
import type {
  OrcaCloudOrgSummary,
  OrcaProfileAuthState,
  OrcaProfileAuthStatus,
  OrcaProfileCloudSummary
} from './orca-profiles'
import {
  DEFAULT_MANAGED_OFFLINE_GRACE_HOURS,
  type OrcaManagedAuthGateState,
  type OrcaManagedPolicyLoadState
} from './orca-managed-policy'

const MAX_CLOCK_ROLLBACK_TOLERANCE_MS = 5 * 60 * 1000

/** True if the user holds membership in at least one allowed organization (even if not yet active). */
export function hasAllowedOrgMembership(
  organizations: readonly OrcaCloudOrgSummary[] | undefined,
  activeOrgId: string | undefined,
  allowedOrgIds: readonly string[] | undefined
): boolean {
  if (!allowedOrgIds || allowedOrgIds.length === 0) {
    return true
  }
  const allowed = new Set(allowedOrgIds)
  if (activeOrgId && allowed.has(activeOrgId)) {
    return true
  }
  return Boolean(organizations?.some((org) => allowed.has(org.orgId)))
}

/** True only when an allowed organization is actively selected and governing the session. */
export function sessionMatchesAllowedOrgs(
  organizations: readonly OrcaCloudOrgSummary[] | undefined,
  activeOrgId: string | undefined,
  allowedOrgIds: readonly string[] | undefined
): boolean {
  if (!allowedOrgIds || allowedOrgIds.length === 0) {
    return true
  }
  if (!activeOrgId) {
    return false
  }
  const allowed = new Set(allowedOrgIds)
  if (!allowed.has(activeOrgId)) {
    return false
  }
  if (organizations && organizations.length > 0) {
    return organizations.some((org) => org.orgId === activeOrgId)
  }
  return true
}

export function findPreferredAllowedOrgId(
  organizations: readonly OrcaCloudOrgSummary[] | undefined,
  activeOrgId: string | undefined,
  allowedOrgIds: readonly string[] | undefined
): string | undefined {
  if (!allowedOrgIds || allowedOrgIds.length === 0) {
    return activeOrgId
  }
  const allowed = new Set(allowedOrgIds)
  if (activeOrgId && allowed.has(activeOrgId)) {
    return activeOrgId
  }
  return organizations?.find((org) => allowed.has(org.orgId))?.orgId
}

export function evaluateManagedAuthGate(
  loadState: OrcaManagedPolicyLoadState,
  auth: {
    state: OrcaProfileAuthState
    cloud?: OrcaProfileCloudSummary
    organizations?: OrcaCloudOrgSummary[]
    capabilities?: OrcaCloudCapabilities
  },
  now = Date.now()
): OrcaManagedAuthGateState | undefined {
  if (loadState.status === 'none') {
    return undefined
  }
  if (loadState.status === 'invalid') {
    return {
      managed: true,
      blocked: true,
      reason: 'policy-invalid',
      offlineGraceHours: DEFAULT_MANAGED_OFFLINE_GRACE_HOURS,
      source: loadState.source,
      error: loadState.error,
      ...(loadState.errorCode ? { errorCode: loadState.errorCode } : {}),
      ...(loadState.errorParams ? { errorParams: loadState.errorParams } : {})
    }
  }
  const { policy } = loadState
  // A telemetry-only policy governs no auth surface: no gate, no managed sign-in copy.
  if (!policy.requireSignIn) {
    return undefined
  }
  const base = {
    managed: true as const,
    ...(policy.allowedOrgIds ? { allowedOrgIds: policy.allowedOrgIds } : {}),
    ...(policy.ssoDomainHint ? { ssoDomainHint: policy.ssoDomainHint } : {}),
    offlineGraceHours: policy.offlineGraceHours,
    source: policy.source
  }
  if (auth.state !== 'connected' || !auth.cloud) {
    return { ...base, blocked: true, reason: 'sign-in-required' }
  }
  if (
    !sessionMatchesAllowedOrgs(auth.organizations, auth.cloud.activeOrgId, policy.allowedOrgIds)
  ) {
    const suggestedOrgId = findPreferredAllowedOrgId(
      auth.organizations,
      auth.cloud.activeOrgId,
      policy.allowedOrgIds
    )
    if (suggestedOrgId) {
      return { ...base, blocked: true, reason: 'org-switch-required', suggestedOrgId }
    }
    return { ...base, blocked: true, reason: 'org-mismatch' }
  }
  const refreshedAt = auth.capabilities?.refreshedAt
  const graceMs = policy.offlineGraceHours * 60 * 60 * 1000
  if (
    typeof refreshedAt === 'number' &&
    Number.isFinite(refreshedAt) &&
    (now - refreshedAt > graceMs || refreshedAt - now > MAX_CLOCK_ROLLBACK_TOLERANCE_MS)
  ) {
    return { ...base, blocked: true, reason: 'offline-grace-expired' }
  }
  return { ...base, blocked: false }
}

export function isManagedAuthBlocked(auth: OrcaProfileAuthStatus | null | undefined): boolean {
  return auth?.managedGate?.blocked === true
}
