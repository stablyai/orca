import { isWslUncPath } from './wsl-paths'

const SLASH_CHAR_CODE = '/'.charCodeAt(0)

export function isWindowsAbsolutePathLike(value: string): boolean {
  const c0 = value.charCodeAt(0)
  const c1 = value.charCodeAt(1)
  if (c0 === 47 || c0 === 92) {
    if (c1 === c0) {
      return true
    }
    // Mixed prefixes (`/\server\share`) are UNC only with server and share;
    // `/\project` stays a POSIX path with a literal backslash.
    return (c1 === 47 || c1 === 92) && /^[\\/]{2}[^\\/]+[\\/]+[^\\/]/.test(value)
  }
  const c2 = value.charCodeAt(2)
  return (
    c1 === 58 && (c2 === 47 || c2 === 92) && ((c0 >= 65 && c0 <= 90) || (c0 >= 97 && c0 <= 122))
  )
}

/** macOS spells one folder `/tmp/x` and `/private/tmp/x`; comparison keys use the short form. */
export function foldDarwinPrivateTmp(
  normalizedPosixPath: string,
  platform: NodeJS.Platform
): string {
  if (platform !== 'darwin') {
    return normalizedPosixPath
  }
  if (normalizedPosixPath === '/private/tmp') {
    return '/tmp'
  }
  return normalizedPosixPath.startsWith('/private/tmp/')
    ? normalizedPosixPath.slice('/private'.length)
    : normalizedPosixPath
}

/** Git Bash/MSYS `/c/...` drive spelling as a native Windows path; other paths stay unchanged. */
export function msysDrivePathToWindows(path: string): string {
  const match = path.match(/^\/([A-Za-z])(?:\/(.*))?$/)
  if (!match) {
    return path
  }

  const driveLetter = match[1].toUpperCase()
  const rest = match[2]?.replace(/\//g, '\\') ?? ''
  return rest ? `${driveLetter}:\\${rest}` : `${driveLetter}:\\`
}

/** Use path syntax, never client OS: Windows drive/UNC roots fold case; WSL UNC and POSIX/macOS stay case-sensitive to avoid merging distinct SSH/WSL files. */
export function isCaseInsensitiveRuntimeRoot(rootPath: string): boolean {
  return isWindowsAbsolutePathLike(rootPath) && !isWslUncPath(rootPath)
}

export function normalizeRelativePath(path: string, rootPath?: string | null): string {
  if (rootPath && !isWindowsAbsolutePathLike(rootPath)) {
    return collapseRuntimePathSlashes(path.startsWith('/') ? path.replace(/^\/+/, '') : path)
  }
  return path.replace(/^[\\/]+/, '').replace(/[\\/]+/g, '/')
}

export function splitPathSegments(path: string, rootPath?: string | null): string[] {
  return normalizeRelativePath(path, rootPath).split('/').filter(Boolean)
}

function isDotfileSegment(segment: string): boolean {
  return segment.length > 1 && segment !== '..' && segment.startsWith('.')
}

export function isDotfileRelativePath(relativePath: string, rootPath?: string | null): boolean {
  if (
    !relativePath.startsWith('.') &&
    !relativePath.includes('/.') &&
    !relativePath.includes('\\.')
  ) {
    return false
  }
  return splitPathSegments(relativePath, rootPath).some(isDotfileSegment)
}

export function normalizeRuntimePathSeparators(value: string): string {
  const normalized = collapseRuntimePathSlashes(
    value.includes('\\') ? value.replace(/\\/g, '/') : value
  )
  if (
    value.startsWith('\\\\') ||
    value.startsWith('//') ||
    /^[\\/]{2}[^\\/]+[\\/]+[^\\/]/.test(value)
  ) {
    return `//${normalized.replace(/^\/+/, '')}`
  }
  return normalized
}

/** Probe // before the dominant FS-event scan; includes is ~30x cheaper than unconditional replacement. */
export function collapseRuntimePathSlashes(value: string): string {
  return value.includes('//') ? value.replace(/\/+/g, '/') : value
}

/** Comparison keys only, never real paths. NFC unifies macOS picker NFD with agent NFC (#10832); this knowingly permits canonical equivalence on byte-exact Linux/SSH hosts. */
export function normalizeRuntimePathForComparison(rawValue: string): string {
  return normalizePathForComparison(rawValue, true, true)
}

/** Platform-aware comparison key: macOS folds Unicode to NFC, Windows/WSL folds path syntax, Linux stays byte-exact (preserving POSIX // paths). */
export function normalizeRuntimePathForLocalPlatform(
  rawValue: string,
  platform: NodeJS.Platform
): string {
  return normalizePathForComparison(rawValue, platform === 'darwin', platform === 'win32')
}

function isLocalWindowsPathLike(value: string, treatForwardDoubleSlashAsUnc: boolean): boolean {
  if (treatForwardDoubleSlashAsUnc) {
    return isWindowsAbsolutePathLike(value)
  }
  return (
    /^[A-Za-z]:[\\/]/.test(value) ||
    /^\\\\[^\\/]+\\[^\\/]+/.test(value) ||
    /^\/\/(?:wsl\.localhost|wsl\$)\/[^/]+/i.test(value)
  )
}

function normalizePathForComparison(
  rawValue: string,
  foldUnicode: boolean,
  treatForwardDoubleSlashAsUnc: boolean
): string {
  // Normalize before any folding so the WSL alias branch below is covered too.
  const value = foldUnicode ? rawValue.normalize('NFC') : rawValue
  const isWindowsPath = isLocalWindowsPathLike(value, treatForwardDoubleSlashAsUnc)
  // Backslash is legal in POSIX names; fold only paths proving Windows drive/UNC semantics.
  const normalized = trimRuntimePathTrailingSlash(
    isWindowsPath ? normalizeRuntimePathSeparators(value) : collapseRuntimePathSlashes(value)
  )
  if (!isWindowsPath) {
    return normalized
  }
  if (
    normalized.charCodeAt(0) === SLASH_CHAR_CODE &&
    normalized.charCodeAt(1) === SLASH_CHAR_CODE
  ) {
    const wslUnc = normalized.match(/^\/\/(?:wsl\.localhost|wsl\$)\/([^/]+)(\/[\s\S]*)?$/i)
    if (wslUnc) {
      // WSL UNC aliases share a case-sensitive Linux tail; only distro/server components fold case.
      return `//wsl/${wslUnc[1].toLowerCase()}${wslUnc[2] ?? ''}`
    }
  }
  return normalized.toLowerCase()
}

export function isRuntimePathAbsolute(
  value: string,
  pathFlavor: 'posix' | 'windows' = isWindowsPathFlavor(value) ? 'windows' : 'posix'
): boolean {
  if (pathFlavor === 'windows') {
    return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\') || value.startsWith('/')
  }
  return value.startsWith('/')
}

export function resolveRuntimePath(
  basePath: string,
  targetPath: string,
  pathFlavor: 'posix' | 'windows' = isWindowsPathFlavor(basePath) || isWindowsPathFlavor(targetPath)
    ? 'windows'
    : 'posix'
): string {
  if (pathFlavor === 'windows' && targetPath.startsWith('\\') && !targetPath.startsWith('\\\\')) {
    const { root } = splitRuntimePathRoot(normalizeRuntimePathSeparators(basePath), 'windows')
    return normalizeRuntimePathDots(`${root || '/'}${targetPath.slice(1)}`, 'windows')
  }
  if (isRuntimePathAbsolute(targetPath, pathFlavor)) {
    return normalizeRuntimePathDots(targetPath, pathFlavor)
  }
  const normalizedBase =
    pathFlavor === 'windows' ? normalizeRuntimePathSeparators(basePath) : basePath
  return normalizeRuntimePathDots(
    `${trimRuntimePathTrailingSlash(normalizedBase)}/${targetPath}`,
    pathFlavor
  )
}

/** One leading slash only: `//server/share` and WSL UNC are Windows roots. Backslash is a literal name character here; relative paths stay ambiguous. */
export function isPosixAbsolutePath(value: string): boolean {
  return value.startsWith('/') && !value.startsWith('//')
}

export function getRuntimePathBasename(value: string, pathFlavor?: 'posix' | 'windows'): string {
  const backslashSeparates = pathFlavor ? pathFlavor === 'windows' : !isPosixAbsolutePath(value)
  let end = value.length
  while (end > 0) {
    const code = value.charCodeAt(end - 1)
    if (code !== SLASH_CHAR_CODE && (code !== 92 || !backslashSeparates)) {
      break
    }
    end -= 1
  }
  if (end === 0) {
    return ''
  }
  const slash = value.lastIndexOf('/', end - 1)
  const separator = backslashSeparates ? Math.max(slash, value.lastIndexOf('\\', end - 1)) : slash
  return value.slice(separator + 1, end)
}

/** Normalize roots once; require already-normalized candidates. WSL UNC normalization is not idempotent (a second pass lowercases the Linux tail), so raw candidates silently mismatch. */
export function createNormalizedPathInsideOrEqualMatcher(
  rootPath: string
): (normalizedCandidate: string) => boolean {
  const root = normalizeRuntimePathForComparison(rootPath)
  const rootWithBoundary =
    root === '/' || /^[a-z]:\/$/i.test(root) ? root : `${root.replace(/\/+$/, '')}/`
  return (normalizedCandidate) =>
    normalizedCandidate === root || normalizedCandidate.startsWith(rootWithBoundary)
}

export function isPathInsideOrEqual(rootPath: string, candidatePath: string): boolean {
  const root = normalizeRuntimePathForComparison(rootPath)
  const candidate = normalizeRuntimePathForComparison(candidatePath)
  if (candidate === root) {
    return true
  }
  if (root === '/' || /^[a-z]:\/$/i.test(root)) {
    return candidate.startsWith(root)
  }
  return candidate.startsWith(root) && candidate.charCodeAt(root.length) === SLASH_CHAR_CODE
}

export function relativePathInsideRoot(rootPath: string, candidatePath: string): string | null {
  const comparisonRoot = normalizeRuntimePathForComparison(rootPath)
  const comparisonCandidate = normalizeRuntimePathForComparison(candidatePath)
  if (comparisonCandidate === comparisonRoot) {
    return ''
  }
  const isRoot = comparisonRoot === '/' || /^[a-z]:\/$/i.test(comparisonRoot)
  if (
    !comparisonCandidate.startsWith(comparisonRoot) ||
    (!isRoot && comparisonCandidate.charCodeAt(comparisonRoot.length) !== SLASH_CHAR_CODE)
  ) {
    return null
  }
  // Classify Windows syntax on NFC too (Kelvin folds to K), preserving raw bytes for returned suffixes; otherwise comparison and slicing count different segments.
  const normalizedCandidate = trimRuntimePathTrailingSlash(
    isWindowsAbsolutePathLike(candidatePath.normalize('NFC'))
      ? normalizeRuntimePathSeparators(candidatePath)
      : collapseRuntimePathSlashes(candidatePath)
  )
  return sliceCandidatePastRootSegments(comparisonRoot, normalizedCandidate)
}

/** Skip whole root segments: NFC/case/UNC folding changes prefix lengths, so character slicing corrupts real suffixes. Scan without allocations during watcher storms. */
export function sliceCandidatePastRootSegments(root: string, candidate: string): string {
  let remainingRootSegments = 0
  let inRootSegment = false
  for (let index = 0; index < root.length; index++) {
    if (root.charCodeAt(index) === SLASH_CHAR_CODE) {
      inRootSegment = false
    } else if (!inRootSegment) {
      inRootSegment = true
      remainingRootSegments++
    }
  }

  let inSegment = false
  for (let index = 0; index < candidate.length; index++) {
    if (candidate.charCodeAt(index) === SLASH_CHAR_CODE) {
      inSegment = false
      continue
    }
    if (!inSegment) {
      inSegment = true
      if (remainingRootSegments-- === 0) {
        return candidate.slice(index)
      }
    }
  }
  return ''
}

export function trimRuntimePathTrailingSlash(value: string): string {
  // Nothing to trim, and neither preserved-root case can match, unless the value ends in `/`.
  if (!value.endsWith('/')) {
    return value
  }
  if (value === '/' || /^[A-Za-z]:\/$/.test(value)) {
    return value
  }
  return value.replace(/\/+$/, '')
}

function isWindowsPathFlavor(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || value.includes('\\') || value.startsWith('//')
}

function normalizeRuntimePathDots(value: string, pathFlavor: 'posix' | 'windows'): string {
  const normalized = pathFlavor === 'windows' ? normalizeRuntimePathSeparators(value) : value
  const { root, rest } = splitRuntimePathRoot(normalized, pathFlavor)
  const segments: string[] = []
  for (const segment of rest.split('/')) {
    if (!segment || segment === '.') {
      continue
    }
    if (segment === '..') {
      if (segments.length > 0 && segments.at(-1) !== '..') {
        segments.pop()
      } else if (!root) {
        segments.push(segment)
      }
      continue
    }
    segments.push(segment)
  }
  const suffix = segments.join('/')
  if (!root) {
    return suffix || '.'
  }
  return suffix ? `${root}${suffix}` : trimRuntimePathTrailingSlash(root)
}

function splitRuntimePathRoot(
  value: string,
  pathFlavor: 'posix' | 'windows'
): { root: string; rest: string } {
  if (pathFlavor === 'windows') {
    const drive = value.match(/^([A-Za-z]:)(?:\/|$)/)
    if (drive) {
      return { root: `${drive[1]}/`, rest: value.slice(drive[0].length) }
    }
    if (value.startsWith('//')) {
      const parts = value.slice(2).split('/')
      if (parts.length >= 2 && parts[0] && parts[1]) {
        const root = `//${parts[0]}/${parts[1]}/`
        return { root, rest: parts.slice(2).join('/') }
      }
      return { root: '//', rest: value.slice(2) }
    }
    if (value.startsWith('/')) {
      return { root: '/', rest: value.slice(1) }
    }
  }
  if (value.startsWith('/')) {
    return { root: '/', rest: value.slice(1) }
  }
  return { root: '', rest: value }
}

/** `path` moved from under `oldRoot` to under `newRoot`, in the new root's separator style; null when it was not inside. */
export function rebasePathInsideRoot(
  path: string,
  oldRoot: string,
  newRoot: string
): string | null {
  const relative = relativePathInsideRoot(oldRoot, path)
  if (relative === null) {
    return null
  }
  if (!relative) {
    return newRoot
  }
  const windowsRoot = isWindowsAbsolutePathLike(newRoot)
  const useBackslash = windowsRoot && newRoot.includes('\\')
  const separator = useBackslash ? '\\' : '/'
  const base = windowsRoot ? newRoot.replace(/[\\/]+$/g, '') : newRoot.replace(/\/+$/g, '')
  const suffix = useBackslash ? relative.replace(/\//g, '\\') : relative
  return `${base}${separator}${suffix}`
}
