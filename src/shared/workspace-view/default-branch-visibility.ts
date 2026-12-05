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

/**
 * Every UI write of the default-branch hide lands here: the new key holds the choice, and the
 * legacy key only ever learns false, so a pre-PR build never hides what this one shows.
 */
export function normalizeDefaultBranchUiUpdates(
  updates: Partial<PersistedUIState>
): Partial<PersistedUIState> {
  if (
    updates.defaultBranchHidden === undefined &&
    updates.hideDefaultBranchWorkspace === undefined
  ) {
    return updates
  }
  const { hideDefaultBranchWorkspace, ...rest } = updates
  const hidden = updates.defaultBranchHidden ?? hideDefaultBranchWorkspace === true
  return hidden
    ? { ...rest, defaultBranchHidden: true }
    : { ...rest, defaultBranchHidden: false, hideDefaultBranchWorkspace: false }
}
