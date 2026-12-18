import { realpath } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import {
  canonicalRelativeChildPath,
  isCanonicalPathInsideOrEqual,
  isSameCanonicalPath
} from './doc-preview-canonical-path'

export function resolveExcludedBoundaryRoots(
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
    const rel = canonicalRelativeChildPath(resolvedBoundary, resolve(excludedPath))
    if (rel) {
      result.push(join(canonicalBoundary, rel))
    }
  }
  return result
}

/** Resolves an anchor directory mirroring a TaskFolder real directory without following anchor-side symlinks or TaskFolder member checkouts. */
export async function resolveMirroredDirectoryRoot(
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
  const rel = canonicalRelativeChildPath(canonicalBoundary, canonicalDir)
  if (!rel) {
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
export function isMirroredRelativeTargetMatch(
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
  const rel = canonicalRelativeChildPath(resolve(requestBoundaryPath), resolve(requestTargetPath))
  if (!rel) {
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

/** Confirms a request path entering a folder companion through its registered link stays inside that companion's source. */
export function isLinkedBoundaryMatch(
  requestPath: string,
  canonicalPath: string,
  linkedBoundaries: readonly { linkPath: string; canonicalSource: string }[]
): boolean {
  const resolvedRequest = resolve(requestPath)
  return linkedBoundaries.some(
    ({ linkPath, canonicalSource }) =>
      isCanonicalPathInsideOrEqual(resolve(linkPath), resolvedRequest) &&
      isCanonicalPathInsideOrEqual(canonicalSource, canonicalPath)
  )
}

/** Finds the first TaskFolder segment that leaves the TaskFolder and requires it to be a 1:1 anchor link containing the path. */
export async function isMirroredLinkMatch(
  requestBoundaryPath: string,
  requestPath: string,
  canonicalBoundary: string,
  canonicalMirroredBoundary: string | null,
  canonicalPath: string,
  excludedBoundaryRoots: readonly string[]
): Promise<boolean> {
  if (!canonicalMirroredBoundary) {
    return false
  }
  const resolvedBoundary = resolve(requestBoundaryPath)
  const rel = canonicalRelativeChildPath(resolvedBoundary, resolve(requestPath))
  if (!rel) {
    return false
  }
  if (
    excludedBoundaryRoots.some((excluded) =>
      isCanonicalPathInsideOrEqual(excluded, join(canonicalBoundary, rel))
    )
  ) {
    return false
  }
  const segments = rel.split(sep)
  for (let index = 1; index <= segments.length; index++) {
    const prefix = segments.slice(0, index).join(sep)
    const linkTarget = await realpath(join(resolvedBoundary, prefix)).catch(() => null)
    if (!linkTarget) {
      return false
    }
    if (!isCanonicalPathInsideOrEqual(canonicalBoundary, linkTarget)) {
      return (
        isSameCanonicalPath(linkTarget, join(canonicalMirroredBoundary, prefix)) &&
        isCanonicalPathInsideOrEqual(linkTarget, canonicalPath)
      )
    }
  }
  return false
}
