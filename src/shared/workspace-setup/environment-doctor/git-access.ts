export const GIT_ACCESS_MODES = ['write', 'read', 'none'] as const

export type GitAccess = (typeof GIT_ACCESS_MODES)[number]

export function isGitAccess(value: unknown): value is GitAccess {
  return GIT_ACCESS_MODES.some((mode) => mode === value)
}
