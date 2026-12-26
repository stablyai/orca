import type { WorkspaceCopyReadiness } from './workspace-copy-types'

/** Windows 11 24H2: the first build whose robocopy block-clones files on a Dev Drive. */
export const MIN_BLOCK_CLONE_BUILD = 26100

/** Microsoft's guide to creating a Dev Drive. */
export const DEV_DRIVE_SETUP_URL = 'https://learn.microsoft.com/windows/dev-drive/'

/** How a host clones files: robocopy onto a ReFS Dev Drive, clonefile on APFS, reflinks on Btrfs or XFS. */
export type CopyPlatform = 'windows' | 'macos' | 'linux'

export function copyPlatformOf(platform: NodeJS.Platform): CopyPlatform | null {
  if (platform === 'win32') {
    return 'windows'
  }
  if (platform === 'darwin') {
    return 'macos'
  }
  return platform === 'linux' ? 'linux' : null
}

/** The host's operating system cannot make copies at all, whatever its drives (older Windows, other systems). */
export function isCopyPlatformUnsupported(
  readiness: Pick<WorkspaceCopyReadiness, 'windowsBuild' | 'copyPlatform'>
): boolean {
  if (readiness.copyPlatform === 'macos' || readiness.copyPlatform === 'linux') {
    return false
  }
  return readiness.windowsBuild === null || readiness.windowsBuild < MIN_BLOCK_CLONE_BUILD
}
