import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../file-access/cross-platform-path'
import type { Repo } from '../repository/repo-types'
import type { ProjectMember } from './project-types'

export type ProjectMemberIndex = {
  hasRepo: (repoId: string | undefined) => boolean
  hasPath: (rawPath: string | undefined) => boolean
  hasCandidate: (candidate: { repoId?: string; path?: string }) => boolean
  record: (candidate: { repoId?: string; path?: string }) => void
}

function resolveMemberHostId(
  member: ProjectMember,
  repoById: ReadonlyMap<string, Repo>
): ExecutionHostId {
  if (member.repoId) {
    const linkedRepo = repoById.get(member.repoId)
    if (linkedRepo) {
      return getRepoExecutionHostId(linkedRepo)
    }
  }
  return member.sourceHostId ?? LOCAL_EXECUTION_HOST_ID
}

/**
 * Tracks already-linked project member repoIds and host-normalized paths so refreshes,
 * folder scans, and multi-repo imports do not append duplicates across path separators or casing.
 */
export function createProjectMemberIndex(args: {
  members: readonly ProjectMember[]
  repoById: ReadonlyMap<string, Repo>
  hostId?: ExecutionHostId
}): ProjectMemberIndex {
  const { members, repoById, hostId } = args
  const repoIds = new Set<string>()
  const normalizedPaths = new Set<string>()

  const addPath = (rawPath: string | undefined): void => {
    if (!rawPath) {
      return
    }
    const normalized = normalizeRuntimePathForComparison(rawPath)
    if (normalized) {
      normalizedPaths.add(normalized)
    }
  }

  for (const member of members) {
    if (member.repoId) {
      repoIds.add(member.repoId)
    }
    if (hostId !== undefined && resolveMemberHostId(member, repoById) !== hostId) {
      continue
    }
    addPath(member.sourcePath)
    if (member.repoId) {
      addPath(repoById.get(member.repoId)?.path)
    }
  }

  const hasRepo = (repoId: string | undefined): boolean => Boolean(repoId && repoIds.has(repoId))

  const hasPath = (rawPath: string | undefined): boolean => {
    if (!rawPath) {
      return false
    }
    const normalized = normalizeRuntimePathForComparison(rawPath)
    return Boolean(normalized && normalizedPaths.has(normalized))
  }

  const hasCandidate = (candidate: { repoId?: string; path?: string }): boolean =>
    hasRepo(candidate.repoId) || hasPath(candidate.path)

  const record = (candidate: { repoId?: string; path?: string }): void => {
    if (candidate.repoId) {
      repoIds.add(candidate.repoId)
    }
    addPath(candidate.path)
  }

  return { hasRepo, hasPath, hasCandidate, record }
}

/** Finds an existing Repo on the same execution host using normalized path comparison. */
export function findHostRepoByPath(args: {
  repos: readonly Repo[]
  hostId: ExecutionHostId
  targetPath: string
}): Repo | undefined {
  const normalizedTarget = normalizeRuntimePathForComparison(args.targetPath)
  if (!normalizedTarget) {
    return undefined
  }
  return args.repos.find(
    (repo) =>
      getRepoExecutionHostId(repo) === args.hostId &&
      normalizeRuntimePathForComparison(repo.path) === normalizedTarget
  )
}

export type ScannedRepoCandidate<T extends { path: string }> = {
  entry: T
  matchingRepo: Repo | undefined
}

/**
 * Filters scanned repository entries down to genuinely unlinked items on the target host,
 * deduplicating across existing member repoIds/paths and normalized intra-scan path duplicates.
 */
export function filterNewScannedRepoEntries<T extends { path: string }>(args: {
  entries: readonly T[]
  members: readonly ProjectMember[]
  repos: readonly Repo[]
  repoById: ReadonlyMap<string, Repo>
  hostId: ExecutionHostId
}): ScannedRepoCandidate<T>[] {
  const { entries, members, repos, repoById, hostId } = args
  const seen = createProjectMemberIndex({ members, repoById, hostId })
  const additions: ScannedRepoCandidate<T>[] = []

  for (const entry of entries) {
    if (seen.hasPath(entry.path)) {
      continue
    }
    const matchingRepo = findHostRepoByPath({ repos, hostId, targetPath: entry.path })
    if (seen.hasCandidate({ repoId: matchingRepo?.id, path: matchingRepo?.path ?? entry.path })) {
      continue
    }
    seen.record({ repoId: matchingRepo?.id, path: matchingRepo?.path ?? entry.path })
    if (matchingRepo && matchingRepo.path !== entry.path) {
      seen.record({ path: entry.path })
    }
    additions.push({ entry, matchingRepo })
  }

  return additions
}
