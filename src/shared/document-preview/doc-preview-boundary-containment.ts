import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export type DocPreviewFileTarget = {
  boundaryPath: string
  /** Additional workspace-owned boundary roots (e.g. TaskFolder folder companion sources). */
  extraBoundaryPaths?: readonly string[]
  /** Plain-folder project anchor mirrored into `boundaryPath` via TaskFolder loose-file symlinks. */
  mirroredBoundaryPath?: string
  /** TaskFolder member checkout paths excluded from anchor mirroring (e.g. Git worktree checkouts). */
  mirroredExcludedPaths?: readonly string[]
  entryPath: string
  implicitRootPath: string | null
  authorizedRootPaths: string[]
  targetPath: string
}

function isCaseInsensitiveWindowsPath(pathValue: string): boolean {
  return process.platform === 'win32' && !pathValue.toLowerCase().startsWith('\\\\wsl')
}

export function isSameCanonicalPath(pathA: string, pathB: string): boolean {
  if (pathA === pathB) {
    return true
  }
  return isCaseInsensitiveWindowsPath(pathA) && relative(pathA, pathB) === ''
}

/** Byte-exact canonical containment on POSIX/WSL so distinct NFC/NFD names stay separate; folds only non-WSL Windows path case. */
export function isCanonicalPathInsideOrEqual(
  canonicalRoot: string,
  canonicalCandidate: string
): boolean {
  if (canonicalCandidate === canonicalRoot) {
    return true
  }
  const rel = relative(canonicalRoot, canonicalCandidate)
  if (rel === '') {
    return isCaseInsensitiveWindowsPath(canonicalRoot)
  }
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function isInsideAnyCanonicalBoundary(
  boundaries: readonly string[],
  canonicalCandidate: string
): boolean {
  return boundaries.some((boundary) => isCanonicalPathInsideOrEqual(boundary, canonicalCandidate))
}

function resolveExcludedBoundaryRoots(
  requestBoundaryPath: string,
  canonicalBoundary: string,
  excludedPaths: readonly string[] | undefined
): string[] {
  if (!excludedPaths?.length) {
    return []
  }
  const resolvedBoundary = resolve(requestBoundaryPath)
  const result: string[] = []
  for (const excludedPath of excludedPaths) {
    const rel = relative(resolvedBoundary, resolve(excludedPath))
    if (rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) {
      result.push(join(canonicalBoundary, rel))
    }
  }
  return result
}

/** Resolves an anchor directory mirroring a TaskFolder real directory without following anchor-side symlinks or TaskFolder member checkouts. */
async function resolveMirroredDirectoryRoot(
  canonicalBoundary: string,
  canonicalMirroredBoundary: string | null,
  excludedBoundaryRoots: readonly string[],
  canonicalDir: string,
  allowBoundarySelf: boolean
): Promise<string | null> {
  if (
    !canonicalMirroredBoundary ||
    !isCanonicalPathInsideOrEqual(canonicalBoundary, canonicalDir)
  ) {
    return null
  }
  if (
    excludedBoundaryRoots.some((excluded) => isCanonicalPathInsideOrEqual(excluded, canonicalDir))
  ) {
    return null
  }
  if (isSameCanonicalPath(canonicalDir, canonicalBoundary)) {
    return allowBoundarySelf ? canonicalMirroredBoundary : null
  }
  const rel = relative(canonicalBoundary, canonicalDir)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return null
  }
  const expectedMirrored = join(canonicalMirroredBoundary, rel)
  const mirrored = await realpath(expectedMirrored).catch(() => null)
  if (!mirrored || !isSameCanonicalPath(mirrored, expectedMirrored)) {
    return null
  }
  if (!allowBoundarySelf && isSameCanonicalPath(mirrored, canonicalMirroredBoundary)) {
    return null
  }
  return mirrored
}

/** Confirms a mirrored-root grant only authorizes a 1:1 relative path under the anchor outside excluded member checkouts. */
function isMirroredRelativeTargetMatch(
  requestBoundaryPath: string,
  requestTargetPath: string,
  canonicalBoundary: string,
  canonicalMirroredBoundary: string | null,
  canonicalTarget: string,
  excludedBoundaryRoots: readonly string[]
): boolean {
  if (!canonicalMirroredBoundary) {
    return false
  }
  const rel = relative(resolve(requestBoundaryPath), resolve(requestTargetPath))
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return false
  }
  const expectedInBoundary = join(canonicalBoundary, rel)
  if (
    excludedBoundaryRoots.some((excluded) =>
      isCanonicalPathInsideOrEqual(excluded, expectedInBoundary)
    )
  ) {
    return false
  }
  return isSameCanonicalPath(join(canonicalMirroredBoundary, rel), canonicalTarget)
}

/** Canonicalizes and authorizes `request.targetPath`; returns its canonical path or null when unauthorized. */
export async function resolveAuthorizedDocPreviewPath(
  request: DocPreviewFileTarget
): Promise<string | null> {
  const [
    canonicalBoundary,
    canonicalMirroredRaw,
    canonicalEntry,
    canonicalTarget,
    canonicalImplicitRoot
  ] = await Promise.all([
    realpath(request.boundaryPath),
    request.mirroredBoundaryPath
      ? realpath(request.mirroredBoundaryPath).catch(() => null)
      : Promise.resolve(null),
    realpath(request.entryPath),
    realpath(request.targetPath),
    request.implicitRootPath === null ? Promise.resolve(null) : realpath(request.implicitRootPath)
  ])
  const canonicalMirroredBoundary =
    canonicalMirroredRaw && !isSameCanonicalPath(canonicalMirroredRaw, canonicalBoundary)
      ? canonicalMirroredRaw
      : null
  const extraResolved = await Promise.all(
    (request.extraBoundaryPaths ?? []).map((root) => realpath(root).catch(() => null))
  )
  const canonicalExtraBoundaries = [...new Set(extraResolved)].filter(
    (root): root is string =>
      root !== null &&
      !isSameCanonicalPath(root, canonicalBoundary) &&
      (canonicalMirroredBoundary === null || !isSameCanonicalPath(root, canonicalMirroredBoundary))
  )
  const canonicalBoundaries = [
    canonicalBoundary,
    ...(canonicalMirroredBoundary ? [canonicalMirroredBoundary] : []),
    ...canonicalExtraBoundaries
  ]
  const implicitRootExclusions = [
    canonicalBoundary,
    ...(canonicalMirroredBoundary ? [canonicalMirroredBoundary] : [])
  ]
  const excludedBoundaryRoots = resolveExcludedBoundaryRoots(
    request.boundaryPath,
    canonicalBoundary,
    request.mirroredExcludedPaths
  )
  const canonicalAuthorizedRoots = await Promise.all(
    request.authorizedRootPaths.map((root) => realpath(root))
  )
  const [mirroredImplicitRoot, ...mirroredAuthorizedRoots] = await Promise.all([
    canonicalImplicitRoot === null
      ? Promise.resolve(null)
      : resolveMirroredDirectoryRoot(
          canonicalBoundary,
          canonicalMirroredBoundary,
          excludedBoundaryRoots,
          canonicalImplicitRoot,
          false
        ),
    ...canonicalAuthorizedRoots.map((root) =>
      resolveMirroredDirectoryRoot(
        canonicalBoundary,
        canonicalMirroredBoundary,
        excludedBoundaryRoots,
        root,
        true
      )
    )
  ])
  const validMirroredAuthorizedRoots = mirroredAuthorizedRoots.filter(
    (root): root is string => root !== null
  )
  const mirroredTargetMatchesRelative = isMirroredRelativeTargetMatch(
    request.boundaryPath,
    request.targetPath,
    canonicalBoundary,
    canonicalMirroredBoundary,
    canonicalTarget,
    excludedBoundaryRoots
  )

  const entryAuthorized =
    isInsideAnyCanonicalBoundary(canonicalBoundaries, canonicalEntry) &&
    isSameCanonicalPath(canonicalTarget, canonicalEntry)
  const directImplicitRootAuthorized =
    canonicalImplicitRoot !== null &&
    !implicitRootExclusions.some((root) => isSameCanonicalPath(root, canonicalImplicitRoot)) &&
    isInsideAnyCanonicalBoundary(canonicalBoundaries, canonicalImplicitRoot) &&
    isCanonicalPathInsideOrEqual(canonicalImplicitRoot, canonicalTarget)
  const mirroredImplicitRootAuthorized =
    mirroredImplicitRoot !== null &&
    mirroredTargetMatchesRelative &&
    isCanonicalPathInsideOrEqual(mirroredImplicitRoot, canonicalTarget)
  const directExplicitRootAuthorized = canonicalAuthorizedRoots.some(
    (root) =>
      isInsideAnyCanonicalBoundary(canonicalBoundaries, root) &&
      isCanonicalPathInsideOrEqual(root, canonicalTarget)
  )
  const mirroredExplicitRootAuthorized =
    mirroredTargetMatchesRelative &&
    validMirroredAuthorizedRoots.some((root) => isCanonicalPathInsideOrEqual(root, canonicalTarget))

  if (
    !isInsideAnyCanonicalBoundary(canonicalBoundaries, canonicalTarget) ||
    (!entryAuthorized &&
      !directImplicitRootAuthorized &&
      !mirroredImplicitRootAuthorized &&
      !directExplicitRootAuthorized &&
      !mirroredExplicitRootAuthorized)
  ) {
    return null
  }
  return canonicalTarget
}
