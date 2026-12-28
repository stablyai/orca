/**
 * A mapped-drive path's share spelling, kept free of Zod: the offline bridge check reads it in
 * Zod-free worker graphs (the catalog worker), which must not load Zod's isolate cost.
 */

/** A drive letter mapped to a distro share; `share` may be a folder inside the distro. */
export type WslMappedDrive = {
  letter: string
  share: string
  /** Set for a Windows drive the distro mounts: only this folder is the move's, never the drive. */
  folder?: string
}

/** A moved workspace on a Windows drive; `share` is where the distro mounts the drive. */
export type WslMoveDriveFolder = WslMappedDrive & { folder: string }

export const WSL_MAPPED_DRIVE_ABSOLUTE = /^([A-Za-z]):[\\/]([\s\S]*)$/

const slashed = (path: string): string => path.replace(/[\\/]+/g, '/').replace(/\/$/, '')

export function isOnWslMappedDrive(path: string, drive: WslMappedDrive): boolean {
  const letter = WSL_MAPPED_DRIVE_ABSOLUTE.exec(path)?.[1].toUpperCase()
  if (letter !== drive.letter.toUpperCase()) {
    return false
  }
  if (drive.folder === undefined) {
    return true
  }
  const target = slashed(path).toLowerCase()
  const folder = slashed(drive.folder).toLowerCase()
  return (target === folder || target.startsWith(`${folder}/`)) && !target.split('/').includes('..')
}

/** `W:\home\x` -> `\\wsl.localhost\Ubuntu\home\x`; the tail keeps its case, which Linux needs. */
export function wslMappedDrivePathToShare(value: string, drive: WslMappedDrive): string | null {
  const match = WSL_MAPPED_DRIVE_ABSOLUTE.exec(value)
  if (!match || !isOnWslMappedDrive(value, drive)) {
    return null
  }
  const segments: string[] = []
  for (const segment of match[2].split(/[\\/]+/)) {
    if (segment === '' || segment === '.') {
      continue
    }
    if (segment === '..') {
      // Past the drive root names no folder of the share.
      if (segments.pop() === undefined) {
        return null
      }
      continue
    }
    segments.push(segment)
  }
  const share = drive.share.replace(/[\\/]+$/, '')
  return segments.length > 0 ? `${share}\\${segments.join('\\')}` : share
}
