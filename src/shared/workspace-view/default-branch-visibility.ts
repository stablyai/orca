import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'

/** Seeded only when this build creates a new profile (no persisted UI state existed on disk). */
export const NEW_PROFILE_DEFAULT_BRANCH_VISIBILITY = {
  defaultBranchHidden: true,
  defaultBranchHiddenNoticeSeen: false,
  _defaultBranchHiddenByDefaultMigrated: true
} as const satisfies Pick<
  PersistedUIState,
  'defaultBranchHidden' | 'defaultBranchHiddenNoticeSeen' | '_defaultBranchHiddenByDefaultMigrated'
>

/** Resolves the effective default-branch hide state, preferring the new persisted key over legacy hideDefaultBranchWorkspace. */
export function resolveHideDefaultBranchWorkspace(
  ui:
    | Pick<Partial<PersistedUIState>, 'defaultBranchHidden' | 'hideDefaultBranchWorkspace'>
    | undefined
): boolean {
  if (typeof ui?.defaultBranchHidden === 'boolean') {
    return ui.defaultBranchHidden
  }
  return ui?.hideDefaultBranchWorkspace === true
}
