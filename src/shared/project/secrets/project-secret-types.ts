import type { ExecutionHostId } from '../../execution-host/execution-host'

export type ProjectSecretProviderKind =
  | 'host-vault'
  | 'aws-secrets-manager'
  | 'onepassword'
  | 'proton-pass'
  | 'host-env'

// Without a field, pass-cli item view prints the entire item.
export function isProtonPassReference(reference: string): boolean {
  if (typeof reference !== 'string' || reference.length > 512 || !reference.startsWith('pass://')) {
    return false
  }
  const parts = reference.slice('pass://'.length).split('/')
  return (
    parts.length === 3 &&
    !/[:@]/.test(parts[0]!) &&
    parts.every((part) => part.length > 0 && part === part.trim() && !/[\p{Cc}?#%\\{}]/u.test(part))
  )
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
  | { kind: 'proton-pass'; reference: string }
  | {
      kind: 'host-env'
      envVarName: string
    }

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
  kind: ProjectSecretProviderKind
  /** Non-secret external reference display (e.g. `op://...` or AWS secretId/jsonKey). */
  referenceDisplay?: string
  updatedAt: number
}

export type ProjectSecretResolutionStatus =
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
    case 'proton-pass':
    case 'onepassword':
      return {
        name: binding.name,
        kind: value.kind,
        referenceDisplay: value.reference,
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
