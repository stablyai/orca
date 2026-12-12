// Which live workspace owns a saved session's cwd, on the host that recorded it; shared by desktop and mobile.

import { parseWslUncPath } from '../../file-access/wsl-paths'
import { splitWorktreeIdForFilesystem } from '../../worktree/id'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import {
  createNormalizedPathInsideOrEqualMatcher,
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison,
  normalizeRuntimePathSeparators
} from '../../file-access/cross-platform-path'
import type { AiVaultSession } from '../contracts/ai-vault-types'
import type { Worktree } from '../../worktree/types'
import { matchAiVaultSessionCwdCandidates } from '../scanning/ai-vault-session-cwd-candidates'
import { aiVaultWorkspaceScopeRoot } from '../scanning/ai-vault-workspace-scope-root'

/** The workspace fields that decide ownership; folder workspaces pass their folder row. */
export type AiVaultSessionOwnerWorkspace = Pick<
  Worktree,
  'id' | 'path' | 'repoId' | 'displayName'
> &
  Partial<Pick<Worktree, 'hostId' | 'isArchived' | 'priorWorktreeIds' | 'taskFolderRoot'>>

export type AiVaultSessionOwnerRepo = {
  id: string
  connectionId?: string | null
  executionHostId?: string | null
}

export type AiVaultSessionWorktreeStatus = 'current' | 'active' | 'archived' | 'unavailable'

export type AiVaultSessionWorktreeInfo = {
  status: AiVaultSessionWorktreeStatus
  label: string
  path: string
  worktreeId?: string
  /** A cwd-based resume target need not be a unique owner. */
  uncertainOwner?: boolean
}

type WorktreeCandidate = {
  worktree: AiVaultSessionOwnerWorkspace
  path: string
  hostId: ExecutionHostId
  status: Exclude<AiVaultSessionWorktreeStatus, 'current'>
  source: 'current-path' | 'prior-path'
  // Precomputed so a 500-session scan doesn't re-normalize ~500 roots per session.
  ownsNormalizedCwd: (normalizedCwd: string) => boolean
  normalizedPathLength: number
  normalizedPath: string
}

export function resolveAiVaultSessionWorktreeInfo({
  session,
  repos = [],
  worktrees,
  activeWorktreeId
}: {
  session: AiVaultSession
  repos?: readonly AiVaultSessionOwnerRepo[]
  worktrees: readonly AiVaultSessionOwnerWorkspace[]
  activeWorktreeId: string | null
}): AiVaultSessionWorktreeInfo | null {
  return withAiVaultCurrentWorktreeStatus(
    resolveWorktreeInfoFromCandidates(session, buildWorktreeCandidates(worktrees, repos)),
    activeWorktreeId
  )
}

/** Stamp current at read time so workspace switches do not rebuild the session map. */
export function withAiVaultCurrentWorktreeStatus(
  worktreeInfo: AiVaultSessionWorktreeInfo | null,
  activeWorktreeId: string | null
): AiVaultSessionWorktreeInfo | null {
  if (!worktreeInfo?.worktreeId || worktreeInfo.worktreeId !== activeWorktreeId) {
    return worktreeInfo
  }
  return worktreeInfo.status === 'current' ? worktreeInfo : { ...worktreeInfo, status: 'current' }
}

function resolveWorktreeInfoFromCandidates(
  session: AiVaultSession,
  candidates: readonly WorktreeCandidate[]
): AiVaultSessionWorktreeInfo | null {
  const sessionHostId = normalizeExecutionHostId(session.executionHostId)
  const hostCandidates = candidates.filter(
    (candidate) => !sessionHostId || candidate.hostId === sessionHostId
  )
  // A live recorded workspace beats cwd because folder workspaces can share one path.
  const recorded = hostCandidates.find(
    (candidate) =>
      candidate.worktree.id === session.structuredSession?.workspaceId &&
      !candidate.worktree.isArchived
  )
  if (recorded) {
    return worktreeInfoFromCandidate(recorded)
  }

  if (!session.cwd) {
    return null
  }

  const remainders = new Map<WorktreeCandidate, number>()
  const matched = matchAiVaultSessionCwdCandidates(
    session,
    session.cwd,
    hostCandidates,
    compareWorktreeCandidates,
    remainders
  )

  const best = matched[0]
  if (!best) {
    return {
      status: 'unavailable',
      label: aiVaultWorktreeCompactPath(session.cwd),
      path: session.cwd
    }
  }

  const info = worktreeInfoFromCandidate(best)
  if (
    session.structuredSession ||
    matched.some(
      (candidate) =>
        candidate.worktree.id !== best.worktree.id &&
        remainders.get(candidate) === remainders.get(best)
    )
  ) {
    info.uncertainOwner = true
  }
  return info
}

function worktreeInfoFromCandidate(candidate: WorktreeCandidate): AiVaultSessionWorktreeInfo {
  return {
    status: candidate.status,
    label: candidate.worktree.displayName || aiVaultWorktreeCompactPath(candidate.path),
    path: candidate.path,
    worktreeId: candidate.worktree.id
  }
}

export function extractWorktreePathFromSessionTitle(title: string): string | null {
  const trimmed = title.trim()
  if (!trimmed) {
    return null
  }

  const suffixMatch = trimmed.match(/\s-\s*Worktree:\s*(.+)$/i)
  if (suffixMatch?.[1]) {
    return suffixMatch[1].trim()
  }

  const inlineMatch = trimmed.match(/\bWorktree:\s*(.+)$/i)
  return inlineMatch?.[1]?.trim() ?? null
}

export function resolveAiVaultSessionWorktreeDisplay(args: {
  session: AiVaultSession
  repos?: readonly AiVaultSessionOwnerRepo[]
  worktrees: readonly AiVaultSessionOwnerWorkspace[]
  activeWorktreeId: string | null
}): AiVaultSessionWorktreeInfo | null {
  return withAiVaultCurrentWorktreeStatus(
    resolveWorktreeDisplayFromCandidates(
      args.session,
      buildWorktreeCandidates(args.worktrees, args.repos ?? [])
    ),
    args.activeWorktreeId
  )
}

function resolveWorktreeDisplayFromCandidates(
  session: AiVaultSession,
  candidates: readonly WorktreeCandidate[]
): AiVaultSessionWorktreeInfo | null {
  const resolved = resolveWorktreeInfoFromCandidates(session, candidates)
  if (resolved) {
    return resolved
  }

  const cwd = session.cwd?.trim()
  if (cwd) {
    return unavailableWorktreeInfo(cwd)
  }

  const titlePath = extractWorktreePathFromSessionTitle(session.title)
  if (titlePath) {
    return unavailableWorktreeInfo(titlePath)
  }

  const branch = session.branch?.trim()
  if (branch) {
    return {
      status: 'unavailable',
      label: branch,
      path: branch
    }
  }

  return null
}

/** Precompute workspace candidates once and cache per-session ownership lazily across streaming batches. */
export function createAiVaultSessionWorktreeResolver(args: {
  repos: readonly AiVaultSessionOwnerRepo[]
  worktrees: readonly AiVaultSessionOwnerWorkspace[]
}): (session: AiVaultSession) => AiVaultSessionWorktreeInfo | null {
  const candidates = buildWorktreeCandidates(args.worktrees, args.repos)
  const bySession = new WeakMap<AiVaultSession, AiVaultSessionWorktreeInfo | null>()
  return (session: AiVaultSession): AiVaultSessionWorktreeInfo | null => {
    const cached = bySession.get(session)
    if (cached !== undefined) {
      return cached
    }
    const resolved = resolveWorktreeDisplayFromCandidates(session, candidates)
    bySession.set(session, resolved)
    return resolved
  }
}

/** Session id to owning workspace, without the active-worktree stamp so workspace switches reuse it. */
export function buildAiVaultSessionWorktreeMap(args: {
  sessions: readonly AiVaultSession[]
  repos: readonly AiVaultSessionOwnerRepo[]
  worktrees: readonly AiVaultSessionOwnerWorkspace[]
}): ReadonlyMap<string, AiVaultSessionWorktreeInfo> {
  const resolveWorktree = createAiVaultSessionWorktreeResolver({
    repos: args.repos,
    worktrees: args.worktrees
  })
  return new Map(
    args.sessions.flatMap((session) => {
      const worktreeInfo = resolveWorktree(session)
      return worktreeInfo ? [[session.id, worktreeInfo] as const] : []
    })
  )
}

export function canJumpToAiVaultSessionWorktree(
  worktreeInfo: AiVaultSessionWorktreeInfo | null
): boolean {
  return Boolean(
    worktreeInfo?.worktreeId &&
    worktreeInfo.status !== 'archived' &&
    worktreeInfo.status !== 'unavailable'
  )
}

export function aiVaultWorktreeCompactPath(pathValue: string): string {
  const parts = normalizeRuntimePathSeparators(pathValue).split('/').filter(Boolean)
  if (parts.length >= 2) {
    return parts.slice(-2).join('/')
  }
  return parts[0] ?? pathValue
}

function buildWorktreeCandidates(
  worktrees: readonly AiVaultSessionOwnerWorkspace[],
  repos: readonly AiVaultSessionOwnerRepo[]
): WorktreeCandidate[] {
  const candidates: WorktreeCandidate[] = []
  const repoById = new Map(repos.map((repo) => [repo.id, repo]))
  for (const worktree of worktrees) {
    const repo = repoById.get(worktree.repoId)
    const hostId =
      normalizeExecutionHostId(worktree.hostId) ??
      (repo ? getRepoExecutionHostId(repo) : LOCAL_EXECUTION_HOST_ID)
    const root = aiVaultWorkspaceScopeRoot(worktree)
    if (hasUsablePath(root)) {
      candidates.push(...makeWorktreeCandidates(worktree, root, hostId, 'current-path'))
    }
    for (const priorWorktreeId of worktree.priorWorktreeIds ?? []) {
      const parsed = splitWorktreeIdForFilesystem(priorWorktreeId)
      if (!parsed || parsed.repoId !== worktree.repoId || !hasUsablePath(parsed.worktreePath)) {
        continue
      }
      candidates.push(
        ...makeWorktreeCandidates(worktree, parsed.worktreePath, hostId, 'prior-path')
      )
    }
  }
  return candidates
}

function makeWorktreeCandidates(
  worktree: AiVaultSessionOwnerWorkspace,
  path: string,
  hostId: ExecutionHostId,
  source: WorktreeCandidate['source']
): WorktreeCandidate[] {
  // A WSL UNC root also owns sessions recorded under its Linux-native cwd.
  const wslPath = parseWslUncPath(path)
  const cwdPaths = wslPath ? [path, wslPath.linuxPath] : [path]
  return cwdPaths.map((cwdPath): WorktreeCandidate => ({
    worktree,
    path,
    hostId,
    status: worktree.isArchived ? 'archived' : 'active',
    source,
    ownsNormalizedCwd: createNormalizedPathInsideOrEqualMatcher(cwdPath),
    normalizedPath: normalizeRuntimePathForComparison(cwdPath),
    normalizedPathLength: normalizeRuntimePathForComparison(path).length
  }))
}

function hasUsablePath(pathValue: string): boolean {
  const trimmed = pathValue.trim()
  return Boolean(trimmed && isRuntimePathAbsolute(trimmed))
}

function compareWorktreeCandidates(left: WorktreeCandidate, right: WorktreeCandidate): number {
  const lengthDifference = right.normalizedPathLength - left.normalizedPathLength
  if (lengthDifference !== 0) {
    return lengthDifference
  }
  if (left.source === right.source) {
    return 0
  }
  return left.source === 'current-path' ? -1 : 1
}

function unavailableWorktreeInfo(pathValue: string): AiVaultSessionWorktreeInfo {
  return {
    status: 'unavailable',
    label: aiVaultWorktreeCompactPath(pathValue),
    path: pathValue
  }
}
