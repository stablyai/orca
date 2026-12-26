export type WslUncPathInfo = {
  distro: string
  linuxPath: string
}

const SLASH_CHAR_CODE = '/'.charCodeAt(0)
const BACKSLASH_CHAR_CODE = '\\'.charCodeAt(0)

function isPathSeparatorCharCode(charCode: number): boolean {
  return charCode === SLASH_CHAR_CODE || charCode === BACKSLASH_CHAR_CODE
}

function startsWithTwoPathSeparators(path: string): boolean {
  return isPathSeparatorCharCode(path.charCodeAt(0)) && isPathSeparatorCharCode(path.charCodeAt(1))
}

export function parseWslUncPath(path: string): WslUncPathInfo | null {
  // Skip normalization/regex for non-UNC paths on the FS-event hot path.
  if (!startsWithTwoPathSeparators(path)) {
    return null
  }
  const normalized = path.includes('\\') ? path.replace(/\\/g, '/') : path
  // Also the namespaced spellings (`\\?\UNC\wsl.localhost\...`, `\\.\UNC\...`) Windows APIs and typed paths carry.
  const match = normalized.match(/^\/\/(?:[?.]\/UNC\/)?(wsl\.localhost|wsl\$)\/([^/]+)(\/.*)?$/i)
  if (!match) {
    return null
  }

  return {
    distro: match[2],
    linuxPath: match[3] ? fromWindowsWslNameChars(match[3]) : '/'
  }
}

const WINDOWS_WSL_NAME_CHAR_STAND_INS = /[\uF05C\uF03A\uF02A\uF03F\uF022\uF03C\uF03E\uF07C]/g

/** Inverse of toWindowsWslNameChars, so a Linux path survives the trip through its Windows form. */
export function fromWindowsWslNameChars(windowsTail: string): string {
  return windowsTail.replace(WINDOWS_WSL_NAME_CHAR_STAND_INS, (char) =>
    String.fromCharCode(char.charCodeAt(0) - 0xf000)
  )
}

/** Linux form of `value` when it is a UNC path of `distro` (either spelling, either slash). */
export function wslUncPathToLinux(value: string, distro: string): string | null {
  const parsed = parseWslUncPath(value)
  // WSL resolves distro names case-insensitively, and so does every UNC path to one.
  return parsed && parsed.distro.toLowerCase() === distro.toLowerCase() ? parsed.linuxPath : null
}

export function isWslUncPath(path: string): boolean {
  return parseWslUncPath(path) !== null
}

/** Translate UNC and drive paths before passing hook/setup paths to WSL bash; leave POSIX paths unchanged. */
export function toLinuxPath(windowsPath: string): string {
  // A literal //wsl$/x on POSIX is an ordinary directory and must survive unchanged.
  const info = process.platform === 'win32' ? parseWslUncPath(windowsPath) : null
  if (info) {
    return info.linuxPath
  }

  return windowsDrivePathToLinux(windowsPath) ?? windowsPath
}

/** `C:\x` → `/mnt/c/x`; null for any other path. Reads no `process`, so sandboxed renderers can call it. */
export function windowsDrivePathToLinux(windowsPath: string): string | null {
  const driveMatch = windowsPath.match(/^([A-Za-z]):[/\\](.*)$/)
  if (!driveMatch) {
    return null
  }
  const driveLetter = driveMatch[1].toLowerCase()
  const rest = fromWindowsWslNameChars(driveMatch[2].replace(/\\/g, '/'))
  return `/mnt/${driveLetter}/${rest}`
}

/** Convert an absolute Linux path in a known WSL distro to its Windows form. */
export function toWindowsWslPath(linuxPath: string, distro: string): string {
  return toWindowsWslDrivePath(linuxPath) ?? toWindowsWslUncPath(linuxPath, distro)
}

/** Keep a Linux path addressable through its distro, including drvfs mounts. */
export function toWindowsWslUncPath(linuxPath: string, distro: string): string {
  return `\\\\wsl.localhost\\${distro}${linuxPath === '/' ? '\\' : toWindowsWslNameChars(linuxPath).replace(/\//g, '\\')}`
}

/**
 * WSL shows Linux name characters a Windows path cannot hold as U+F000 plus the character, on 9p
 * and drvfs alike. Without this, the file `a\b` would become the nested path `a` then `b`.
 */
export function toWindowsWslNameChars(linuxPath: string): string {
  return linuxPath.replace(/[\\:*?"<>|]/g, (char) =>
    String.fromCharCode(0xf000 + char.charCodeAt(0))
  )
}

/**
 * Join a git-reported path (always `/`, from status or a diff) onto a WSL UNC worktree, naming the
 * file as the share does. Null for any other base, so callers keep their own join there.
 */
export function joinWslUncGitPath(basePath: string, gitRelativePath: string): string | null {
  if (!isWslUncPath(basePath)) {
    return null
  }
  const separator = basePath.includes('\\') ? '\\' : '/'
  const tail = toWindowsWslNameChars(gitRelativePath.replace(/^\/+/, '')).replace(/\/+/g, separator)
  return tail ? `${basePath.replace(/[\\/]+$/, '')}${separator}${tail}` : basePath
}

/** Both UNC spellings of a WSL path: `\\\\wsl.localhost\\` and the older `\\\\wsl$\\`. */
export function toWindowsWslUncPathSpellings(linuxPath: string, distro: string): string[] {
  const localhost = toWindowsWslUncPath(linuxPath, distro)
  return [localhost, `\\\\wsl$${localhost.slice('\\\\wsl.localhost'.length)}`]
}

/** Resolve an absolute POSIX base within the repo’s WSL distro; Windows otherwise treats it as drive-relative and discards it (STA-4772). Other forms pass through.
 * Keep drvfs on the distro UNC view so mirroring retains WSL terminal routing. Preserve ambiguous multi-slash/backslash roots unchanged; collapse dot segments so creation and ownership classification agree. */
export function resolveWslRepoWorktreeBasePath(repoPath: string, basePath: string): string {
  const repoWsl = parseWslUncPath(repoPath)
  if (!repoWsl || !/^\/(?!\/)/.test(basePath)) {
    return basePath
  }
  const collapsed = collapsePosixDotSegments(basePath)
  return toWindowsWslUncPath(collapsed, repoWsl.distro)
}

function collapsePosixDotSegments(absolutePosixPath: string): string {
  const segments: string[] = []
  for (const segment of absolutePosixPath.split('/')) {
    if (!segment || segment === '.') {
      continue
    }
    if (segment === '..') {
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return `/${segments.join('/')}`
}

// Fold share aliases, distro and drvfs drive tails; ordinary Linux paths remain case-sensitive.
export function foldWslUncPathCaseInsensitiveParts(path: string): string | null {
  const parsed = parseWslUncPath(path)
  if (!parsed) {
    return null
  }
  // Only lowercase /mnt is drvfs; /MNT stays case-sensitive.
  const linuxPath = /^\/mnt\/[a-zA-Z](?:\/|$)/.test(parsed.linuxPath)
    ? parsed.linuxPath.toLowerCase()
    : parsed.linuxPath
  return `//wsl.localhost/${parsed.distro.toLowerCase()}${linuxPath === '/' ? '' : linuxPath}`
}

/**
 * The spelling a WSL-hosted tool answers in for `path`. Git-in-the-distro resolves relative output
 * against the Linux path, not the caller's UNC spelling, and realpath cannot bridge the two spaces.
 */
export function toWslExecutionSpace(path: string): string {
  return parseWslUncPath(path)?.linuxPath ?? path
}

/** Classify the lowercase drvfs prefix only. Keep separate from toWindowsWslDrivePath’s whole-path validation, which rejects stray line terminators. */
const DRVFS_LINUX_PATH = /^\/mnt\/[a-z](?:\/|$)/

/** True for a Linux path that is really a Windows drive reached through drvfs. */
export function isDrvfsLinuxPath(linuxPath: string): boolean {
  return DRVFS_LINUX_PATH.test(linuxPath)
}

// A repo on a Windows drive reached through the distro stays a Windows project.
const WINDOWS_DRIVE_MOUNT = /^\/mnt\/[a-z](\/|$)/i

/** A `\\wsl.localhost` path's distro; `drive` when it is a Windows drive seen through it. */
export type WslUncPathSubject = { distro: string; drive: boolean }

export function wslUncPathSubject(path: string): WslUncPathSubject | null {
  const parsed = parseWslUncPath(path)
  return parsed
    ? { distro: parsed.distro, drive: WINDOWS_DRIVE_MOUNT.test(parsed.linuxPath) }
    : null
}

/** The distro a `\\wsl.localhost` folder could move to a WSL host of; null for a Windows drive. */
export function wslHostMovableDistroOfPath(path: string): string | null {
  const subject = wslUncPathSubject(path)
  return subject && !subject.drive ? subject.distro : null
}

function escapesDriveMount(tail: string): boolean {
  let depth = 0
  for (const segment of tail.split('/')) {
    if (!segment || segment === '.') {
      continue
    }
    if (segment === '..') {
      if (depth === 0) {
        return true
      }
      depth -= 1
      continue
    }
    depth += 1
  }
  return false
}

/** Drvfs bytes belong to a Windows drive regardless of which distro mounted it. */
export function toWindowsWslDrivePath(linuxPath: string): string | null {
  // Dot excludes line terminators, preventing stray CR/output lines from becoming drive paths.
  const match = linuxPath.match(/^\/mnt\/([a-z])(\/.*)?$/)
  if (!match || escapesDriveMount(match[2] ?? '')) {
    return null
  }
  const tail = toWindowsWslNameChars(match[2] ?? '').replace(/\//g, '\\')
  return `${match[1].toUpperCase()}:${tail || '\\'}`
}

/** Return the distro crossing the 9p/drvfs boundary: drive paths under WSL runtime, or UNC drvfs mounts regardless of runtime. Linux-native, ordinary UNC, POSIX and SSH paths do not cross. */
export function getWslFilesystemBoundaryDistro(args: {
  projectPath: string
  wslRuntimeDistro?: string | null
}): string | null {
  const wsl = parseWslUncPath(args.projectPath)
  if (wsl) {
    return isDrvfsLinuxPath(wsl.linuxPath) ? wsl.distro : null
  }
  if (!/^[A-Za-z]:[\\/]/.test(args.projectPath)) {
    return null
  }
  return args.wslRuntimeDistro || null
}

/** Queue dead-share subdirectories by host. Local disks need no lane because they do not block comparably. */
export function uncRouteKey(cwd: string): string | null {
  // Windows git lists UNC worktrees as //host/share; on POSIX //x is a local path.
  if (
    !startsWithTwoPathSeparators(cwd) ||
    (process.platform !== 'win32' && !cwd.startsWith('\\\\'))
  ) {
    return null
  }
  const wslInfo = parseWslUncPath(cwd)
  if (wslInfo) {
    return `wsl:${wslInfo.distro.trim().toLowerCase()}`
  }
  const server = cwd.slice(2).split(/[\\/]/, 1)[0]
  return `unc:${server.toLowerCase()}`
}

/** Match command routing: a native UNC cwd takes precedence over a distro hint. */
export function wslDistroForCommand(cwd: string | undefined, override?: string): string | null {
  if (process.platform !== 'win32') {
    return null
  }
  return (cwd ? parseWslUncPath(cwd)?.distro : undefined) ?? override ?? null
}

/** `\\wsl.localhost\<distro>\mnt\c\x` → `C:\x`; null for any other path. */
export function wslUncDrivePathToWindows(path: string, distro: string): string | null {
  // Separators are already `/`; a `\` left in the Linux path is part of a name.
  const linux = wslUncPathToLinux(path, distro)
  // Same rule as foldWslUncPathCaseInsensitiveParts: only lowercase `/mnt` is drvfs, any letter case.
  const match = linux?.match(/^\/mnt\/([a-zA-Z])(\/.*)?$/)
  if (!match || escapesDriveMount(match[2] ?? '')) {
    return null
  }
  const tail = toWindowsWslNameChars((match[2] ?? '').replace(/\/+$/, '')).replace(/\//g, '\\')
  return `${match[1].toUpperCase()}:${tail || '\\'}`
}

/** Normalize Windows hook transcript paths so `/C:/...` and `\\?\UNC\wsl...` / `\\.\UNC\wsl...` hit the normal gates. */
export function normalizeWindowsTranscriptPath(
  path: string,
  platform: NodeJS.Platform = process.platform
): string {
  const trimmed = path.trim()
  if (platform !== 'win32' || !trimmed) {
    return trimmed
  }
  if (/^\/[A-Za-z]:(\/|$)/.test(trimmed)) {
    return trimmed.slice(1)
  }
  if (/^[\\/]{2}[?.][\\/]UNC[\\/](wsl\.localhost|wsl\$)[\\/]/i.test(trimmed)) {
    return `\\\\${trimmed.slice('\\\\?\\UNC\\'.length)}`
  }
  return trimmed
}
