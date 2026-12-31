import type { ExecutionHostId } from '../../execution-host/execution-host'

export type ProjectSecretProviderKind =
  | 'host-vault'
  | 'aws-secrets-manager'
  | 'onepassword'
  | 'infisical'
  | 'host-env'

export type InfisicalSecretReference = {
  secretKey: string
  environment?: string
  path?: string
}

export type InfisicalHostAuthSelection =
  | { mode: 'machine' }
  | { mode: 'cli-session'; profile: string }

export type InfisicalHostAuthState =
  | { status: 'unconfigured'; defaultMode: 'cli-session' }
  | { status: 'legacy'; selection: { mode: 'machine' } }
  | { status: 'configured'; selection: InfisicalHostAuthSelection }
  | { status: 'stale' }

type InfisicalConnectionStatus =
  | 'verified'
  | 'cli-missing'
  | 'session-required'
  | 'vault-unavailable'
  | 'network'
  | 'domain-untrusted'
  | 'token-required'
  | 'token-rejected'
  | 'unavailable'

export type InfisicalConnectionResult = {
  status: InfisicalConnectionStatus
  profile?: string
  profiles?: string[]
}

export type InfisicalMachineAuthStatus = {
  revision: string | null
  source: 'environment' | 'stored' | 'none'
  storedDomain?: string
  storedInactive?: boolean
  environmentDomain?: string
  trustedDomain?: string
  environmentAvailable: boolean
}

export type HostSecretBindingValue =
  | {
      kind: 'host-vault'
      /** Opaque host-local key inside Electron safeStorage or orcad's host vault. Never crosses hosts. */
      sealedRef: string
    }
  | {
      kind: 'aws-secrets-manager'
      /** Secret name or full ARN in AWS Secrets Manager. */
      secretId: string
      /** Optional JSON property key when SecretString stores a JSON object. */
      jsonKey?: string
      region?: string
      profile?: string
    }
  | {
      kind: 'onepassword'
      /** Secret reference in `op://<vault>/<item>/<field>` format. */
      reference: string
      account?: string
    }
  | {
      kind: 'host-env'
      envVarName: string
    }
  | ({ kind: 'infisical' } & InfisicalSecretReference)

export type SetProjectSecretBindingInput = { projectId: string; name: string } & (
  | Exclude<HostSecretBindingValue, { kind: 'host-vault' }>
  | { kind: 'host-vault'; literalValue: string }
)

/** Host-local binding mapping a Project's declared secret name to a host-resolvable source.
 * Stored strictly per execution host — never embedded on portable Project rows. */
export type HostProjectSecretBinding = {
  projectId: string
  hostId: ExecutionHostId
  name: string
  value: HostSecretBindingValue
  updatedAt: number
}

/** Wire-safe summary returned to UI/clients — never carries raw secret values or sealed blobs. */
export type ProjectSecretBindingSummary = {
  name: string
  /** Non-secret external reference display (e.g. `op://...` or AWS secretId/jsonKey). */
  referenceDisplay?: string
  updatedAt: number
} & (
  | { kind: Exclude<ProjectSecretProviderKind, 'infisical'> }
  | { kind: 'infisical'; infisicalReference: InfisicalSecretReference }
)

type ProjectSecretResolutionStatus =
  | 'resolved'
  | 'missing-binding'
  | 'resolution-failed'
  | 'ref-rejected'

export type ProjectSecretCheckEntry = {
  name: string
  required: boolean
  status: ProjectSecretResolutionStatus
  providerKind?: ProjectSecretProviderKind
  error?: string
}

export type ProjectSecretReadinessResult = {
  ready: boolean
  entries: ProjectSecretCheckEntry[]
  /** Resolved plaintext env map — stays strictly in-memory on the executing host for process injection. */
  resolvedEnv: Record<string, string>
}

export function copyProjectSecretReadinessResult(
  result: ProjectSecretReadinessResult
): ProjectSecretReadinessResult {
  return {
    ready: result.ready,
    entries: result.entries.map((entry) => ({ ...entry })),
    resolvedEnv: { ...result.resolvedEnv }
  }
}

export function applyRequired(
  result: ProjectSecretReadinessResult,
  declarations: readonly { name: string; required?: boolean }[]
): ProjectSecretReadinessResult {
  const requiredByName = new Map(declarations.map((decl) => [decl.name, decl.required !== false]))
  const entries = result.entries.map((entry) => ({
    ...entry,
    required: requiredByName.get(entry.name) ?? entry.required
  }))
  return {
    ready: entries.every((entry) => entry.status === 'resolved' || !entry.required),
    entries,
    resolvedEnv: result.resolvedEnv
  }
}

export function discardObsoleteInfisicalValues(
  result: ProjectSecretReadinessResult
): ProjectSecretReadinessResult {
  const resolvedEnv = { ...result.resolvedEnv }
  const entries = result.entries.map((entry): ProjectSecretCheckEntry => {
    if (entry.providerKind !== 'infisical') {
      return entry
    }
    delete resolvedEnv[entry.name]
    return {
      ...entry,
      status: 'resolution-failed',
      error: 'The Infisical configuration changed during lookup. Retry on this host.'
    }
  })
  return {
    ready: entries.every((entry) => entry.status === 'resolved' || !entry.required),
    entries,
    resolvedEnv
  }
}

export function summarizeSecretBinding(
  binding: HostProjectSecretBinding
): ProjectSecretBindingSummary {
  const { value } = binding
  switch (value.kind) {
    case 'host-vault':
      return {
        name: binding.name,
        kind: value.kind,
        updatedAt: binding.updatedAt
      }
    case 'aws-secrets-manager':
      return {
        name: binding.name,
        kind: value.kind,
        referenceDisplay: value.jsonKey ? `${value.secretId}#${value.jsonKey}` : value.secretId,
        updatedAt: binding.updatedAt
      }
    case 'onepassword':
      return {
        name: binding.name,
        kind: value.kind,
        referenceDisplay: value.reference,
        updatedAt: binding.updatedAt
      }
    case 'infisical':
      return {
        name: binding.name,
        kind: value.kind,
        referenceDisplay: value.secretKey,
        infisicalReference: {
          secretKey: value.secretKey,
          ...(value.environment !== undefined ? { environment: value.environment } : {}),
          ...(value.path !== undefined ? { path: value.path } : {})
        },
        updatedAt: binding.updatedAt
      }
    case 'host-env':
      return {
        name: binding.name,
        kind: value.kind,
        referenceDisplay: `$${value.envVarName}`,
        updatedAt: binding.updatedAt
      }
  }
}
