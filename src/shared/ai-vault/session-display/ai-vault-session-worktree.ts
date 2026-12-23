// Which live workspace owns a saved session's cwd, on the host that recorded it; shared by desktop and mobile.

import { parseWslUncPath } from '../../file-access/wsl-paths'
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
import { aiVaultSessionCwdRemainders } from '../scanning/ai-vault-session-cwd-candidates'
import { aiVaultPriorWorktreePaths } from '../scanning/ai-vault-prior-worktree-paths'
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
  /** The native jump target cannot be confirmed as the session's owner. */
  ambiguousOwner?: true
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
  activeWorktreeId,
  paneOwnerWorkspaceId
}: {
  session: AiVaultSession
  repos?: readonly AiVaultSessionOwnerRepo[]
  worktrees: readonly AiVaultSessionOwnerWorkspace[]
  activeWorktreeId: string | null
  paneOwnerWorkspaceId?: string | null
}): AiVaultSessionWorktreeInfo | null {
  return withAiVaultCurrentWorktreeStatus(
    resolveWorktreeInfoFromCandidates(
      session,
      buildWorktreeCandidates(worktrees, repos),
      paneOwnerWorkspaceId
    ),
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
  candidates: readonly WorktreeCandidate[],
  paneOwnerWorkspaceId?: string | null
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
    return worktreeInfoFromCandidate(recorded, paneOwnerWorkspaceId)
  }

  if (!session.cwd) {
    return null
  }

  const remainders = aiVaultSessionCwdRemainders(session, session.cwd, hostCandidates)
  const matched = [...remainders.keys()].sort((left, right) => {
    const byRoot = right.normalizedPathLength - left.normalizedPathLength
    const byDistance = session.cwdAliases?.length
      ? (remainders.get(left) ?? 0) - (remainders.get(right) ?? 0)
      : 0
    return (
      byDistance ||
      byRoot ||
      Number(left.source === 'prior-path') - Number(right.source === 'prior-path') ||
      Number(right.worktree.id === paneOwnerWorkspaceId) -
        Number(left.worktree.id === paneOwnerWorkspaceId)
    )
  })

  const best = matched[0]
  if (!best) {
    return unavailableWorktreeInfo(session.cwd)
  }

  const info = worktreeInfoFromCandidate(best, paneOwnerWorkspaceId)
  // Alias length breaks native jump ties but cannot establish ownership.
  if (
    best.status === 'active' &&
    !paneOwnerWorkspaceId &&
    matched.some(
      (other) =>
        other.status === 'active' &&
        other.worktree.id !== best.worktree.id &&
        other.source === best.source &&
        remainders.get(other) === remainders.get(best)
    )
  ) {
    info.ambiguousOwner = true
  }
  return info
}

function worktreeInfoFromCandidate(
  candidate: WorktreeCandidate,
  paneOwnerWorkspaceId?: string | null
): AiVaultSessionWorktreeInfo {
  return {
    status: candidate.status,
    label: candidate.worktree.displayName || aiVaultWorktreeCompactPath(candidate.path),
    path: candidate.path,
    worktreeId: candidate.worktree.id,
    ...(paneOwnerWorkspaceId && paneOwnerWorkspaceId !== candidate.worktree.id
      ? { ambiguousOwner: true }
      : {})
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
  candidates: readonly WorktreeCandidate[],
  paneOwnerWorkspaceId?: string | null
): AiVaultSessionWorktreeInfo | null {
  const resolved = resolveWorktreeInfoFromCandidates(session, candidates, paneOwnerWorkspaceId)
  if (resolved) {
    return resolved
  }

  const path = session.cwd?.trim() || extractWorktreePathFromSessionTitle(session.title)
  if (path) {
    return unavailableWorktreeInfo(path)
  }

  const branch = session.branch?.trim()
  return branch ? { status: 'unavailable', label: branch, path: branch } : null
}

/** Precompute candidates once and cache per-session ownership per pane-owner hint across streaming batches. */
export function createAiVaultSessionWorktreeResolver(args: {
  repos: readonly AiVaultSessionOwnerRepo[]
  worktrees: readonly AiVaultSessionOwnerWorkspace[]
}): (
  session: AiVaultSession,
  paneOwnerWorkspaceId?: string | null
) => AiVaultSessionWorktreeInfo | null {
  const candidates = buildWorktreeCandidates(args.worktrees, args.repos)
  const bySession = new WeakMap<
    AiVaultSession,
    { paneOwnerWorkspaceId: string | null; resolved: AiVaultSessionWorktreeInfo | null }
  >()
  return (session, paneOwnerWorkspaceId = null) => {
    const cached = bySession.get(session)
    if (cached && cached.paneOwnerWorkspaceId === paneOwnerWorkspaceId) {
      return cached.resolved
    }
    const resolved = resolveWorktreeDisplayFromCandidates(session, candidates, paneOwnerWorkspaceId)
    bySession.set(session, { paneOwnerWorkspaceId, resolved })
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
    for (const priorPath of aiVaultPriorWorktreePaths(worktree)) {
      candidates.push(...makeWorktreeCandidates(worktree, priorPath, hostId, 'prior-path'))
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

function unavailableWorktreeInfo(pathValue: string): AiVaultSessionWorktreeInfo {
  return {
    status: 'unavailable',
    label: aiVaultWorktreeCompactPath(pathValue),
    path: pathValue
  }
}
