import {
  parseFileLinkLocation,
  type ParsedFileLinkLocation as ParsedExplicitFileLinkTarget
} from './file-link-location'
import {
  joinAbsolutePath,
  normalizeAbsolutePath,
  resolveTildePath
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
  const driveRelative = /^([A-Za-z]):(?![\\/])(.*)$/s.exec(pathText)
  if (driveRelative) {
    return resolveDriveRelativePath(driveRelative[1], driveRelative[2], cwd)
  }
  return normalizeAbsolutePath(pathText)?.normalized ?? joinAbsolutePath(cwd, pathText)
}

/** `C:reports\a.txt` is relative to the drive's current folder, which only a cwd on that drive tells us. */
function resolveDriveRelativePath(drive: string, rest: string, cwd: string): string | null {
  const base = normalizeAbsolutePath(cwd)
  if (base?.rootKind !== 'windows' || base.normalized[0] !== drive.toUpperCase()) {
    return null
  }
  return joinAbsolutePath(base.normalized, rest)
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
