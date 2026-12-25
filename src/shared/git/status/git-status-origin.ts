const GIT_STATUS_ORIGINS = [
  'worktree-activity',
  'worktree-safety',
  'checks-panel',
  'checks-manual-refresh',
  'manual-refresh',
  'post-mutation',
  'branch-switch',
  'review',
  'worktree-delete',
  'workspace-storage',
  'workspace-cleanup',
  'submodule',
  'cli-open-changed',
  'mobile'
] as const

export type GitStatusOrigin = (typeof GIT_STATUS_ORIGINS)[number]

export function parseGitStatusOrigin(value: unknown): GitStatusOrigin | undefined {
  return GIT_STATUS_ORIGINS.find((origin) => origin === value)
}
