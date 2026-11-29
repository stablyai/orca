import identity from './product-identity.json'

// Authoritative desktop identity: packaging config (config/electron-builder.config.cjs) reads this same JSON.
export const PRODUCT_NAME = identity.productName
export const PRODUCT_APPLICATION_ID = identity.applicationId
export const DEV_PRODUCT_NAME = identity.development.applicationName
export const DEV_SHARED_PROFILE_DIRECTORY_NAME = identity.development.sharedProfileDirectoryName
export const DEV_WORKTREE_PROFILES_DIRECTORY_NAME =
  identity.development.worktreeProfilesDirectoryName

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
