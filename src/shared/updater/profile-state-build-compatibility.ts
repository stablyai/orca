import { hasReachedAppVersion } from '../app-lifecycle/identity/app-version'

// v1.4.214 is the first stable release containing the SQLite profile cutover.
export const SQLITE_PROFILE_RELEASE_FLOOR = '1.4.214'

// Shown verbatim in every locale; the renderer supplies it rather than trusting status params.
export const PROFILE_STATE_LATEST_JSON_ROLLBACK_COMMAND =
  'orca profile state rollback --latest-json --profile-id <id>'

export function predatesSqliteProfileStorage(
  currentVersion: string,
  targetVersion: string
): boolean {
  return (
    hasReachedAppVersion(currentVersion, SQLITE_PROFILE_RELEASE_FLOOR) &&
    !hasReachedAppVersion(targetVersion, SQLITE_PROFILE_RELEASE_FLOOR)
  )
}
