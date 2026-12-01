import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'

export const DEFAULT_HIDE_DEFAULT_BRANCH_WORKSPACE = true

type DefaultBranchVisibilityFields = Pick<
  PersistedUIState,
  | 'hideDefaultBranchWorkspace'
  | 'defaultBranchHiddenNoticeSeen'
  | '_defaultBranchHiddenByDefaultMigrated'
>

/** Moves a profile onto hiding the default branch once; null when it already moved. */
export function migrateDefaultBranchHiddenByDefault(
  ui: Partial<PersistedUIState> | undefined
): DefaultBranchVisibilityFields | null {
  if (ui?._defaultBranchHiddenByDefaultMigrated === true) {
    return null
  }
  return {
    hideDefaultBranchWorkspace: true,
    // Why: someone who already hid it chose this, so there is nothing to announce.
    defaultBranchHiddenNoticeSeen:
      ui?.defaultBranchHiddenNoticeSeen === true || ui?.hideDefaultBranchWorkspace === true,
    _defaultBranchHiddenByDefaultMigrated: true
  }
}
