import { win32 } from 'node:path'

export function isOrcaDevProfile(env: NodeJS.ProcessEnv): boolean {
  const path = env.ORCA_USER_DATA_PATH
  if (!path) {
    return false
  }
  if (path === env.ORCA_DEV_USER_DATA_PATH) {
    return true
  }

  // Match the shared and per-worktree profiles from dev-instance-isolation on either separator.
  const name = win32.basename(path)
  return (
    name === 'orca-dev' ||
    (win32.basename(win32.dirname(path)) === 'orca-dev-wt' && /^[\da-f]{10}$/.test(name))
  )
}
