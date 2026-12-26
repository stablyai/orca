export type RepoCommandKind = 'issue' | 'review'

export const REPO_COMMAND_YAML_KEY = {
  issue: 'issueCommand',
  review: 'reviewCommand'
} as const satisfies Record<RepoCommandKind, string>

export function isRepoCommandKind(value: unknown): value is RepoCommandKind {
  return value === 'issue' || value === 'review'
}
