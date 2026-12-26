export type RepoCommandKind = 'issue' | 'review'

// Doubles as the persisted trust key, so each value must be an OrcaHookTrustKind.
export const REPO_COMMAND_YAML_KEY = {
  issue: 'issueCommand',
  review: 'reviewCommand'
} as const satisfies Record<RepoCommandKind, string>

export const DEFAULT_REPO_COMMAND_TEMPLATE = {
  issue: 'Complete {{artifact_url}}',
  review: 'Review {{artifact_url}}'
} as const satisfies Record<RepoCommandKind, string>

export function isRepoCommandKind(value: unknown): value is RepoCommandKind {
  return value === 'issue' || value === 'review'
}

export function getRepoCommandKindForLinkedItemType(
  type: 'issue' | 'pr' | 'mr' | undefined | null
): RepoCommandKind {
  return type === 'pr' || type === 'mr' ? 'review' : 'issue'
}
