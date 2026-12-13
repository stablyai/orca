import path from 'node:path'
import type {
  PlannedTaskFolderMember,
  TaskFolderLayoutPlan,
  TaskFolderMemberInput
} from './task-folder-types'

export type TaskFolderLayoutOptions = {
  taskRootPath: string
  members: readonly TaskFolderMemberInput[]
  /** When false (default), 0-1 members returns null to preserve the single-repo worktree fast path. */
  forceMultiRepoLayout?: boolean
  /** Override path semantics for cross-platform testing ('posix' | 'win32'). */
  pathFlavor?: 'posix' | 'win32'
}

function getPathOps(flavor?: 'posix' | 'win32'): typeof path.posix | typeof path.win32 {
  if (flavor === 'win32') {
    return path.win32
  }
  if (flavor === 'posix') {
    return path.posix
  }
  return process.platform === 'win32' ? path.win32 : path.posix
}

function sanitizeSegment(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[\\/]+/g, '-')
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .replace(/^\.+/, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return cleaned || 'member'
}

function normalizeRelativeSegments(raw: string, isWin32: boolean): string | null {
  // Why: a backslash is a file-name character on POSIX; only Windows separates on it.
  const normalized = (isWin32 ? raw.replace(/\\/g, '/') : raw)
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    return null
  }
  const segments = normalized.split('/')
  if (
    segments.some(
      (segment) => segment === '' || segment === '.' || segment === '..' || segment === '.git'
    )
  ) {
    return null
  }
  return normalized
}

function splitPathForComparison(
  targetPath: string,
  pathOps: typeof path.posix | typeof path.win32,
  isWin32: boolean
): { root: string; segments: string[]; compareSegments: string[] } {
  const normalized =
    pathOps.normalize(targetPath).replace(/[\\/]+$/, '') || pathOps.parse(targetPath).root
  const parsed = pathOps.parse(normalized)
  const root = isWin32 ? parsed.root.toLowerCase() : parsed.root
  const rest = normalized.slice(parsed.root.length)
  const segments = rest ? rest.split(isWin32 ? /[\\/]+/ : /\/+/).filter(Boolean) : []
  const compareSegments = isWin32 ? segments.map((s) => s.toLowerCase()) : segments
  return { root, segments, compareSegments }
}

function computeCommonAnchor(
  sourcePaths: readonly string[],
  pathOps: typeof path.posix | typeof path.win32,
  isWin32: boolean
): string | null {
  if (sourcePaths.length < 2) {
    return null
  }
  const splitPaths = sourcePaths.map((p) => splitPathForComparison(p, pathOps, isWin32))
  const first = splitPaths[0]!
  if (!first.root) {
    return null
  }
  for (const entry of splitPaths) {
    if (entry.root !== first.root) {
      return null
    }
  }
  let commonLen = first.compareSegments.length
  for (const entry of splitPaths.slice(1)) {
    commonLen = Math.min(commonLen, entry.compareSegments.length)
    for (let i = 0; i < commonLen; i++) {
      if (entry.compareSegments[i] !== first.compareSegments[i]) {
        commonLen = i
        break
      }
    }
  }
  if (commonLen === 0) {
    return null
  }
  // If one member is nested inside another (anchor equals a member's own path), fall back to flat mounting
  // to avoid nested git worktree creation conflicts.
  if (splitPaths.some((entry) => entry.segments.length === commonLen)) {
    return null
  }
  return pathOps.join(pathOps.parse(sourcePaths[0]!).root, ...first.segments.slice(0, commonLen))
}

function allocateUniqueRelativePath(base: string, used: Set<string>): string {
  const lower = base.toLowerCase()
  if (!used.has(lower)) {
    used.add(lower)
    return base
  }
  let suffix = 2
  while (used.has(`${lower}-${suffix}`)) {
    suffix++
  }
  const unique = `${base}-${suffix}`
  used.add(unique.toLowerCase())
  return unique
}

/** Plan a multi-repo TaskFolder layout, mirroring the deepest common ancestor when safe
 * and falling back to flat unique mount points across drives or nested repos. */
export function planTaskFolderLayout(
  options: TaskFolderLayoutOptions
): TaskFolderLayoutPlan | null {
  const { taskRootPath, members, forceMultiRepoLayout = false, pathFlavor } = options
  if (!forceMultiRepoLayout && members.length <= 1) {
    return null
  }
  if (members.length === 0) {
    return null
  }

  const pathOps = getPathOps(pathFlavor)
  const isWin32 = pathOps === path.win32
  const normalizedRoot = pathOps.normalize(taskRootPath)
  const hasExplicitRelPaths = members.some((member) => Boolean(member.relativePath))
  const anchorPath = hasExplicitRelPaths
    ? null
    : computeCommonAnchor(
        members.map((member) => member.sourcePath),
        pathOps,
        isWin32
      )

  const usedRelPaths = new Set<string>()
  const plannedMembers: PlannedTaskFolderMember[] = []

  for (const member of members) {
    let desiredRel: string | null = null
    if (member.relativePath) {
      desiredRel = normalizeRelativeSegments(member.relativePath, isWin32)
    } else if (anchorPath) {
      const rel = pathOps.relative(anchorPath, pathOps.normalize(member.sourcePath))
      desiredRel = normalizeRelativeSegments(rel, isWin32)
    }
    const baseRel =
      desiredRel ?? sanitizeSegment(member.displayName || pathOps.basename(member.sourcePath))
    const relativePath = allocateUniqueRelativePath(baseRel, usedRelPaths)
    const checkoutPath = pathOps.join(normalizedRoot, ...relativePath.split('/'))

    plannedMembers.push({
      memberId: member.memberId,
      displayName: member.displayName,
      kind: member.kind,
      sourcePath: member.sourcePath,
      checkoutPath,
      relativePath,
      ...(member.repoId ? { repoId: member.repoId } : {}),
      ...(member.baseRef ? { baseRef: member.baseRef } : {})
    })
  }

  return {
    taskRootPath: normalizedRoot,
    anchorPath,
    members: plannedMembers,
    extraRoots: []
  }
}
