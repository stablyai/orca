import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../file-access/cross-platform-path'
import type { ProjectMember } from '../project-config-types'
import type { TaskFolderMemberCheckout } from './task-folder-types'

/** Matches companion worktree layout naming so picker values and materialized paths stay aligned. */
export function sanitizeTaskFolderMemberSegment(name: string, fallback: string): string {
  const cleaned = name
    .trim()
    .replaceAll(/[\\/]+/g, '-')
    .replaceAll(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^\.+/, '')
    .replace(/^-+|-+$/g, '')
  return !cleaned || cleaned === '.git' ? fallback : cleaned
}

/** Normalize and validate a relative subdirectory inside a multi-repo TaskFolder root. */
export function normalizeProjectAgentCwdRelativePath(
  raw: string | null | undefined
): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('\0')) {
    return null
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    return null
  }
  const normalized = trimmed.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (!normalized || normalized.startsWith('/')) {
    return null
  }
  const segments = normalized.split('/')
  if (
    segments.some(
      (segment) =>
        segment === '' ||
        segment === '.' ||
        segment === '..' ||
        segment === '.git' ||
        /^[a-zA-Z]:/.test(segment)
    )
  ) {
    return null
  }
  return segments.join('/')
}

/** Resolve `configuredAgentCwd` to a subdirectory strictly inside `taskFolderRoot`, or null if unset/invalid. */
export function resolveConfiguredProjectAgentCwd(args: {
  taskFolderRoot: string | null | undefined
  configuredAgentCwd: string | null | undefined
}): string | null {
  const root = args.taskFolderRoot?.trim()
  if (!root) {
    return null
  }
  const relative = normalizeProjectAgentCwdRelativePath(args.configuredAgentCwd)
  if (!relative) {
    return null
  }
  const useBackslash = isWindowsAbsolutePathLike(root) && root.includes('\\')
  const separator = useBackslash ? '\\' : '/'
  const base = root.replace(/[\\/]+$/g, '')
  const suffix = useBackslash ? relative.replaceAll('/', '\\') : relative
  const candidate = `${base}${separator}${suffix}`
  const verifiedRelative = relativePathInsideRoot(root, candidate)
  if (!verifiedRelative) {
    return null
  }
  return candidate
}

/** Apply project-level `agentCwd` only when the caller requested no cwd or one of the default roots. */
export function resolveTaskFolderAgentLaunchCwd(args: {
  taskFolderRoot: string | null | undefined
  worktreePath?: string | null
  requestedCwd?: string | null
  configuredAgentCwd: string | null | undefined
}): string | undefined {
  const trimmedRequested = args.requestedCwd?.trim() || undefined
  const resolvedDefault = resolveConfiguredProjectAgentCwd({
    taskFolderRoot: args.taskFolderRoot,
    configuredAgentCwd: args.configuredAgentCwd
  })
  if (!resolvedDefault) {
    return trimmedRequested
  }
  if (!trimmedRequested) {
    return resolvedDefault
  }
  const requestedKey = normalizeRuntimePathForComparison(trimmedRequested)
  const rootKey = args.taskFolderRoot
    ? normalizeRuntimePathForComparison(args.taskFolderRoot)
    : null
  const worktreeKey = args.worktreePath
    ? normalizeRuntimePathForComparison(args.worktreePath)
    : null
  if ((rootKey && requestedKey === rootKey) || (worktreeKey && requestedKey === worktreeKey)) {
    return resolvedDefault
  }
  return trimmedRequested
}

/** Resolve the unique relative path values a multi-repo member picker offers for `config.agentCwd`. */
export function resolveProjectAgentCwdMemberPaths(
  members: readonly Pick<ProjectMember, 'id' | 'displayName' | 'relativePath'>[],
  taskFolderMembers?: readonly Pick<TaskFolderMemberCheckout, 'memberId' | 'relativePath'>[]
): Map<string, string> {
  const materializedByMemberId = new Map<string, string>()
  for (const checkout of taskFolderMembers ?? []) {
    const normalized = normalizeProjectAgentCwdRelativePath(checkout.relativePath)
    if (normalized) {
      materializedByMemberId.set(checkout.memberId, normalized)
    }
  }
  const used = new Set<string>()
  const result = new Map<string, string>()
  members.forEach((member, index) => {
    const explicit =
      materializedByMemberId.get(member.id) ??
      normalizeProjectAgentCwdRelativePath(member.relativePath)
    const base =
      explicit ?? sanitizeTaskFolderMemberSegment(member.displayName, `member-${index + 1}`)
    let candidate = base
    let suffix = 2
    while (used.has(candidate.toLowerCase())) {
      candidate = `${base}-${suffix}`
      suffix += 1
    }
    used.add(candidate.toLowerCase())
    result.set(member.id, candidate)
  })
  return result
}
