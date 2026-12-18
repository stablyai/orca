export const DEFAULT_MANAGED_OFFLINE_GRACE_HOURS = 72
export const MAX_MANAGED_OFFLINE_GRACE_HOURS = 720

export type OrcaManagedPolicySource =
  | 'macos-mdm'
  | 'windows-registry'
  | 'linux-etc'
  | 'dev-override'

export const DEVICE_RESTRICTIONS = [
  'disableTelemetry',
  'disableOrcaCloud',
  'disableArtifactSharing',
  'disableRelay',
  'disableMobileAccess',
  'disableRemoteControl',
  'disableSshHosts',
  'disableRemoteWorkspaces',
  'disableEmbeddedBrowser',
  'disableBrowserDataImport',
  'disableComputerUse',
  'disablePlugins',
  'disableBots',
  'disableUnattendedAgents'
] as const

export type DeviceRestriction = (typeof DEVICE_RESTRICTIONS)[number]

export const MANAGED_PERMISSION_MODES = ['ask', 'auto'] as const
export type ManagedPermissionMode = (typeof MANAGED_PERMISSION_MODES)[number]

export function isManagedPermissionMode(value: unknown): value is ManagedPermissionMode {
  return MANAGED_PERMISSION_MODES.some((mode) => mode === value)
}

export type ManagedAgentPolicy = {
  allowedAgents: readonly ('claude' | 'codex')[]
  allowedPermissionModes: readonly ManagedPermissionMode[]
  defaultPermissionMode?: ManagedPermissionMode
}

export type OrcaManagedPolicy = Partial<Record<DeviceRestriction, boolean>> & {
  agentPolicy?: ManagedAgentPolicy
  requireSignIn: boolean
  allowedOrgIds?: string[]
  ssoDomainHint?: string
  offlineGraceHours: number
  source: OrcaManagedPolicySource
  scope?: 'machine' | 'user'
}

export type OrcaManagedPolicyLoadState =
  | { status: 'none'; source?: OrcaManagedPolicySource; scope?: 'machine' | 'user' }
  | { status: 'active'; policy: OrcaManagedPolicy }
  | {
      status: 'invalid'
      source: OrcaManagedPolicySource
      scope?: 'machine' | 'user'
      /** English; RPC refusals and logs embed it as is. */
      error: string
      /** Set for policy-value errors, so the UI can translate them; absent for read failures. */
      errorCode?: OrcaManagedPolicyErrorCode
    }

export type OrcaManagedPolicyErrorCode =
  | 'not-object'
  | 'invalid-require-sign-in'
  | 'invalid-allowed-org-ids'
  | 'invalid-sso-domain-hint'
  | 'invalid-offline-grace-hours'
  | 'invalid-disable-telemetry'
  | 'allowed-org-ids-without-sign-in'

export type OrcaManagedAuthGateReason =
  | 'sign-in-required'
  | 'org-switch-required'
  | 'org-mismatch'
  | 'offline-grace-expired'
  | 'policy-invalid'

export type OrcaManagedAuthGateState = {
  managed: true
  blocked: boolean
  reason?: OrcaManagedAuthGateReason
  allowedOrgIds?: string[]
  suggestedOrgId?: string
  ssoDomainHint?: string
  offlineGraceHours: number
  source: OrcaManagedPolicySource
  error?: string
  errorCode?: OrcaManagedPolicyErrorCode
}

const ORG_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const SSO_DOMAIN_HINT_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/

function parseBooleanValue(value: unknown): boolean | null {
  if (typeof value === 'boolean') {
    return value
  }
  if (value === 1 || value === '1' || value === 'true' || value === 'TRUE') {
    return true
  }
  if (value === 0 || value === '0' || value === 'false' || value === 'FALSE') {
    return false
  }
  return null
}

function parseOrgIdsValue(value: unknown): string[] | null {
  let candidates: unknown[]
  if (Array.isArray(value)) {
    candidates = value
  } else if (typeof value === 'string') {
    candidates = value
      .split(/[\s,;]+/)
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
  } else {
    return null
  }
  const parsed: string[] = []
  for (const entry of candidates) {
    if (typeof entry !== 'string') {
      return null
    }
    const trimmed = entry.trim()
    if (!ORG_ID_PATTERN.test(trimmed)) {
      return null
    }
    if (!parsed.includes(trimmed)) {
      parsed.push(trimmed)
    }
  }
  return parsed
}

function parseOfflineGraceHours(value: unknown): number | null {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim().length > 0
        ? Number(value.trim())
        : Number.NaN
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > MAX_MANAGED_OFFLINE_GRACE_HOURS) {
    return null
  }
  return numeric
}

export function parseRawManagedPolicy(
  raw: unknown,
  source: OrcaManagedPolicySource
): OrcaManagedPolicyLoadState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      status: 'invalid',
      source,
      error: 'Managed policy must be a JSON object or dictionary.',
      errorCode: 'not-object'
    }
  }
  const entries = new Map<string, unknown>()
  for (const [key, value] of Object.entries(raw)) {
    const name = key.toLowerCase()
    if (entries.has(name)) {
      return { status: 'invalid', source, error: 'Duplicate managed policy key.' }
    }
    entries.set(name, value)
  }

  let requireSignIn: boolean | undefined
  if (entries.has('requiresignin')) {
    const parsed = parseBooleanValue(entries.get('requiresignin'))
    if (parsed === null) {
      return {
        status: 'invalid',
        source,
        error: 'Invalid requireSignIn value in managed policy.',
        errorCode: 'invalid-require-sign-in'
      }
    }
    requireSignIn = parsed
  }

  let allowedOrgIds: string[] | undefined
  if (entries.has('allowedorgids')) {
    const parsed = parseOrgIdsValue(entries.get('allowedorgids'))
    if (parsed === null) {
      return {
        status: 'invalid',
        source,
        error: 'Invalid allowedOrgIds value in managed policy.',
        errorCode: 'invalid-allowed-org-ids'
      }
    }
    if (parsed.length > 0) {
      allowedOrgIds = parsed
    }
  }

  let ssoDomainHint: string | undefined
  if (entries.has('ssodomainhint')) {
    const domain = entries.get('ssodomainhint')
    if (typeof domain !== 'string') {
      return {
        status: 'invalid',
        source,
        error: 'Invalid ssoDomainHint value in managed policy.',
        errorCode: 'invalid-sso-domain-hint'
      }
    }
    const trimmed = domain.trim().toLowerCase()
    if (trimmed.length > 0) {
      if (trimmed.length > 253 || !SSO_DOMAIN_HINT_PATTERN.test(trimmed)) {
        return {
          status: 'invalid',
          source,
          error: 'Invalid ssoDomainHint value in managed policy.',
          errorCode: 'invalid-sso-domain-hint'
        }
      }
      ssoDomainHint = trimmed
    }
  }

  let offlineGraceHours = DEFAULT_MANAGED_OFFLINE_GRACE_HOURS
  if (entries.has('offlinegracehours')) {
    const parsed = parseOfflineGraceHours(entries.get('offlinegracehours'))
    if (parsed === null) {
      return {
        status: 'invalid',
        source,
        error: `offlineGraceHours must be an integer between 1 and ${MAX_MANAGED_OFFLINE_GRACE_HOURS}.`,
        errorCode: 'invalid-offline-grace-hours'
      }
    }
    offlineGraceHours = parsed
  }

  const restrictions: Partial<Record<DeviceRestriction, boolean>> = {}
  for (const key of DEVICE_RESTRICTIONS) {
    const name = key.toLowerCase()
    if (!entries.has(name)) {
      continue
    }
    const value = entries.get(name)
    const parsed =
      typeof value === 'boolean'
        ? value
        : source === 'windows-registry' && (value === 0 || value === 1)
          ? value === 1
          : null
    if (parsed === null) {
      return {
        status: 'invalid',
        source,
        error: `Invalid ${key} value in managed policy.`,
        ...(key === 'disableTelemetry' ? { errorCode: 'invalid-disable-telemetry' } : {})
      }
    }
    if (parsed) {
      restrictions[key] = true
    }
  }

  let agentPolicy: ManagedAgentPolicy | undefined
  const agents = entries.get('allowedagents')
  const modes = entries.get('allowedpermissionmodes')
  const defaultPermissionMode = entries.get('defaultpermissionmode')
  const hasModes = entries.has('allowedpermissionmodes') || entries.has('defaultpermissionmode')
  if (entries.has('allowedagents') || hasModes) {
    if (!Array.isArray(agents) || !agents.every((a) => a === 'claude' || a === 'codex')) {
      return { status: 'invalid', source, error: 'Expected allowedAgents listing claude or codex.' }
    }
    if (!agents.length && !hasModes) {
      agentPolicy = { allowedAgents: [], allowedPermissionModes: [] }
    } else if (
      !agents.length ||
      !Array.isArray(modes) ||
      !modes.every(isManagedPermissionMode) ||
      !isManagedPermissionMode(defaultPermissionMode) ||
      !modes.includes(defaultPermissionMode)
    ) {
      return {
        status: 'invalid',
        source,
        error:
          'A nonempty allowedAgents list requires allowedPermissionModes (ask or auto) and a listed defaultPermissionMode. Omit both mode keys otherwise.'
      }
    } else {
      agentPolicy = { allowedAgents: agents, allowedPermissionModes: modes, defaultPermissionMode }
    }
  }

  const effectiveRequireSignIn = requireSignIn ?? Boolean(allowedOrgIds?.length)
  if (!effectiveRequireSignIn && allowedOrgIds?.length) {
    return {
      status: 'invalid',
      source,
      error: 'allowedOrgIds cannot be set when requireSignIn is false.',
      errorCode: 'allowed-org-ids-without-sign-in'
    }
  }
  if (effectiveRequireSignIn && restrictions.disableOrcaCloud) {
    return { status: 'invalid', source, error: 'Required sign-in conflicts with disableOrcaCloud.' }
  }
  if (!effectiveRequireSignIn && !agentPolicy && Object.keys(restrictions).length === 0) {
    return { status: 'none', source }
  }

  return {
    status: 'active',
    policy: {
      requireSignIn: effectiveRequireSignIn,
      ...(allowedOrgIds ? { allowedOrgIds } : {}),
      ...(ssoDomainHint ? { ssoDomainHint } : {}),
      offlineGraceHours,
      ...(agentPolicy ? { agentPolicy } : {}),
      ...restrictions,
      source
    }
  }
}
