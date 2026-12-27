import {
  parseFileLinkLocation,
  type ParsedFileLinkLocation as ParsedExplicitFileLinkTarget
} from './file-link-location'
import {
  isPosixPathRoot,
  joinAbsolutePath,
  joinNormalizedAbsolutePath,
  normalizeAbsolutePath,
  parseWindowsDriveRelativePath,
  resolveTildePath,
  resolveWindowsDriveRelativePath
} from './file-link-path-normalization'

export type ResolvedExplicitFileLinkTarget = Pick<
  ParsedExplicitFileLinkTarget,
  'line' | 'column'
> & {
  absolutePath: string
}

type ParseExplicitFileLinkTargetOptions = {
  allowRelativeDirectoryPath?: boolean
}

function canKeepTrailingSeparator(pathText: string): boolean {
  // Bare roots are ambiguous link targets; absolute/tilde paths need a real segment to identify directories.
  if (
    /^[\\/]+$/.test(pathText) ||
    /^~[\\/]$/.test(pathText) ||
    /^[\\/]?[A-Za-z]:[\\/]$/.test(pathText)
  ) {
    return false
  }
  return /^(?:~[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(pathText)
}

export function parseExplicitFileLinkTarget(
  value: string,
  options: ParseExplicitFileLinkTargetOptions = {}
): ParsedExplicitFileLinkTarget | null {
  const parsed = parseFileLinkLocation(value)
  if (!parsed) {
    return null
  }
  const { pathText, line, column } = parsed
  const hasLineOrColumn = line !== null || column !== null
  if (/^[\\/]\s/.test(pathText)) {
    return null
  }
  if (/[\\/]$/.test(pathText)) {
    const canKeepRelativeDirectory = options.allowRelativeDirectoryPath === true && !hasLineOrColumn
    if (hasLineOrColumn || (!canKeepRelativeDirectory && !canKeepTrailingSeparator(pathText))) {
      return null
    }
  }

  return { pathText, line, column }
}

export function resolveExplicitFileLinkTargetPath(
  pathText: string,
  cwd: string,
  homePath?: string | null
): string | null {
  if (/^~[\\/]/.test(pathText)) {
    return resolveTildePath(pathText, cwd, homePath)
  }
  const driveRelative = parseWindowsDriveRelativePath(pathText)
  if (driveRelative) {
    const normalizedCwd = normalizeAbsolutePath(cwd)
    if (!normalizedCwd) {
      return null
    }
    // Colons are valid filename characters on POSIX and WSL guests, so `a:b.txt` stays relative there.
    if (isPosixPathRoot(normalizedCwd)) {
      return joinNormalizedAbsolutePath(normalizedCwd, pathText)
    }
    return resolveWindowsDriveRelativePath(driveRelative, normalizedCwd)
  }
  return normalizeAbsolutePath(pathText)?.normalized ?? joinAbsolutePath(cwd, pathText)
}

export function resolveExplicitFileLinkTarget(
  parsed: ParsedExplicitFileLinkTarget,
  cwd: string,
  homePath?: string | null
): ResolvedExplicitFileLinkTarget | null {
  const absolutePath = resolveExplicitFileLinkTargetPath(parsed.pathText, cwd, homePath)
  if (!absolutePath) {
    return null
  }

  return {
    absolutePath,
    line: parsed.line,
    column: parsed.column
  }
}
