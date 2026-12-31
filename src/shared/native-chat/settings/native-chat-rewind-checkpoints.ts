export const REWIND_CHECKPOINT_PROJECT_OVERRIDES = ['inherit', 'enabled', 'disabled'] as const
export type RewindCheckpointsProjectOverride = (typeof REWIND_CHECKPOINT_PROJECT_OVERRIDES)[number]

const REWIND_CHECKPOINT_REPO_OVERRIDES = ['enabled', 'disabled'] as const
export type RewindCheckpointsRepoOverride = (typeof REWIND_CHECKPOINT_REPO_OVERRIDES)[number]

type ResolveRewindCheckpointsEnabledInput = {
  globalEnabled?: boolean
  projectOverrides?: Readonly<Record<string, RewindCheckpointsProjectOverride | undefined>>
  projectId?: string | null
}

export type ResolvedRewindCheckpointsEnabled = {
  enabled: boolean
  source: 'project' | 'global'
}

/** Normalizes a persisted or incoming per-project override; `'inherit'` and invalid values omit the override. */
export function normalizeRewindCheckpointsRepoOverride(
  value: unknown
): RewindCheckpointsRepoOverride | undefined {
  return value === 'enabled' || value === 'disabled' ? value : undefined
}

export function resolveRepoRewindCheckpointsEnabled(input: {
  globalEnabled?: boolean
  repoOverride?: unknown
}): ResolvedRewindCheckpointsEnabled {
  const override = normalizeRewindCheckpointsRepoOverride(input.repoOverride)
  if (override === 'enabled') {
    return { enabled: true, source: 'project' }
  }
  if (override === 'disabled') {
    return { enabled: false, source: 'project' }
  }
  return { enabled: input.globalEnabled !== false, source: 'global' }
}

/** Resolves effective pre-turn Git rewind checkpoint capture from global default and optional per-project override. */
export function resolveRewindCheckpointsEnabled(
  input: ResolveRewindCheckpointsEnabledInput
): ResolvedRewindCheckpointsEnabled {
  const projectId = input.projectId?.trim()
  const repoOverride =
    projectId && input.projectOverrides && Object.hasOwn(input.projectOverrides, projectId)
      ? input.projectOverrides[projectId]
      : undefined
  return resolveRepoRewindCheckpointsEnabled({
    globalEnabled: input.globalEnabled,
    repoOverride
  })
}
