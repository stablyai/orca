import identity from './product-identity.json'

// Authoritative product identity: packaging config (config/electron-builder.config.cjs) reads this same JSON.
export const PRODUCT_NAME = identity.productName
export const PRODUCT_APPLICATION_ID = identity.applicationId
export const DEV_PRODUCT_NAME = identity.development.applicationName
export const DEV_SHARED_PROFILE_DIRECTORY_NAME = identity.development.sharedProfileDirectoryName
export const DEV_WORKTREE_PROFILES_DIRECTORY_NAME =
  identity.development.worktreeProfilesDirectoryName

// Runtime identity: the executable names, daemon name, URL scheme and service namespace Kairo owns.
export const CLI_COMMAND_NAME = identity.runtime.cliCommandName
export const CLI_DEV_COMMAND_NAME = identity.runtime.cliDevCommandName
export const DAEMON_COMMAND_NAME = identity.runtime.daemonCommandName
export const URL_SCHEME = identity.runtime.urlScheme
export const WINDOWS_CLI_COMMAND_NAME = `${CLI_COMMAND_NAME}.cmd`

/** The user-wide home Kairo owns for hooks, credentials, keybindings and shared caches. */
export const APPLICATION_HOME_DIRECTORY_NAME = `.${CLI_COMMAND_NAME}`

/** launchd labels and the systemd unit derive from the app id so Kairo never adopts Orca's namespace. */
export const SERVICE_LABEL_NAMESPACE = PRODUCT_APPLICATION_ID
export const SERVE_LAUNCHD_LABEL = `${SERVICE_LABEL_NAMESPACE}.serve`
export const SERVE_SYSTEMD_UNIT_NAME = `${CLI_COMMAND_NAME}-serve.service`
export const DAEMON_JOB_LABEL_PREFIX = `${SERVICE_LABEL_NAMESPACE}.terminal`

/** True for the shared and per-worktree profile layouts the Kairo dev runner creates. */
export function isDevProfileUserDataPath(userDataPath: string | undefined): boolean {
  if (!userDataPath) {
    return false
  }
  const segments = userDataPath.split(/[\\/]/)
  return (
    segments.includes(DEV_SHARED_PROFILE_DIRECTORY_NAME) ||
    segments.includes(DEV_WORKTREE_PROFILES_DIRECTORY_NAME)
  )
}
