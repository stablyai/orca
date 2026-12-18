import { realpath } from 'node:fs/promises'
import { isCanonicalPathInsideOrEqual, isSameCanonicalPath } from './doc-preview-canonical-path'
import {
  isLinkedBoundaryMatch,
  isMirroredLinkMatch,
  isMirroredRelativeTargetMatch,
  resolveExcludedBoundaryRoots,
  resolveMirroredDirectoryRoot
} from './doc-preview-task-folder-layout'

/** A TaskFolder link location and the registered source it must resolve to. */
export type DocPreviewLinkedBoundary = {
  linkPath: string
  sourcePath: string
}

export type DocPreviewFileTarget = {
  boundaryPath: string
  /** TaskFolder folder companions; their sources are only reachable through their registered link. */
  linkedBoundaries?: readonly DocPreviewLinkedBoundary[]
  /** Plain-folder project anchor mirrored into `boundaryPath` via TaskFolder loose-file symlinks. */
  mirroredBoundaryPath?: string
  /** TaskFolder member checkout paths excluded from anchor mirroring (e.g. Git worktree checkouts). */
  mirroredExcludedPaths?: readonly string[]
  entryPath: string
  implicitRootPath: string | null
  authorizedRootPaths: string[]
  targetPath: string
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
  const linkedResolved = await Promise.all(
    (request.linkedBoundaries ?? []).map(async ({ linkPath, sourcePath }) => {
      const canonicalSource = await realpath(sourcePath).catch(() => null)
      return canonicalSource ? { linkPath, canonicalSource } : null
    })
  )
  const canonicalLinkedBoundaries = linkedResolved.filter(
    (linked): linked is { linkPath: string; canonicalSource: string } =>
      linked !== null &&
      !isSameCanonicalPath(linked.canonicalSource, canonicalBoundary) &&
      (canonicalMirroredBoundary === null ||
        !isSameCanonicalPath(linked.canonicalSource, canonicalMirroredBoundary))
  )
  const canonicalExtraBoundaries = [
    ...new Set(canonicalLinkedBoundaries.map((linked) => linked.canonicalSource))
  ]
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
  // Grants are stored as paths, so a root that leaves the TaskFolder must stay under the TaskFolder link it entered through.
  const isLayoutBound = async (
    requestPath: string | null,
    canonicalPath: string | null
  ): Promise<boolean> =>
    requestPath !== null &&
    canonicalPath !== null &&
    (isCanonicalPathInsideOrEqual(canonicalBoundary, canonicalPath) ||
      isLinkedBoundaryMatch(requestPath, canonicalPath, canonicalLinkedBoundaries) ||
      (await isMirroredLinkMatch(
        request.boundaryPath,
        requestPath,
        canonicalBoundary,
        canonicalMirroredBoundary,
        canonicalPath,
        excludedBoundaryRoots
      )))
  const [entryLayoutBound, implicitRootLayoutBound, ...authorizedRootsLayoutBound] =
    await Promise.all([
      isLayoutBound(request.entryPath, canonicalEntry),
      isLayoutBound(request.implicitRootPath, canonicalImplicitRoot),
      ...canonicalAuthorizedRoots.map((root, index) =>
        isLayoutBound(request.authorizedRootPaths[index], root)
      )
    ])
  const mirroredTargetMatchesRelative = isMirroredRelativeTargetMatch(
    request.boundaryPath,
    request.targetPath,
    canonicalBoundary,
    canonicalMirroredBoundary,
    canonicalTarget,
    excludedBoundaryRoots
  )

  const entryAuthorized = entryLayoutBound && isSameCanonicalPath(canonicalTarget, canonicalEntry)
  const directImplicitRootAuthorized =
    implicitRootLayoutBound &&
    canonicalImplicitRoot !== null &&
    !implicitRootExclusions.some((root) => isSameCanonicalPath(root, canonicalImplicitRoot)) &&
    isCanonicalPathInsideOrEqual(canonicalImplicitRoot, canonicalTarget)
  const mirroredImplicitRootAuthorized =
    mirroredImplicitRoot !== null &&
    mirroredTargetMatchesRelative &&
    isCanonicalPathInsideOrEqual(mirroredImplicitRoot, canonicalTarget)
  const directExplicitRootAuthorized = canonicalAuthorizedRoots.some(
    (root, index) =>
      authorizedRootsLayoutBound[index] && isCanonicalPathInsideOrEqual(root, canonicalTarget)
  )
  const mirroredExplicitRootAuthorized =
    mirroredTargetMatchesRelative &&
    validMirroredAuthorizedRoots.some((root) => isCanonicalPathInsideOrEqual(root, canonicalTarget))

  if (
    !canonicalBoundaries.some((root) => isCanonicalPathInsideOrEqual(root, canonicalTarget)) ||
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
