// Which live workspace owns a saved session's cwd, on the host that recorded it; shared by desktop and mobile.

import { normalizeExecutionHostId } from '../../execution-host/execution-host'
import { normalizeRuntimePathSeparators } from '../../file-access/cross-platform-path'
import type { AiVaultSession } from '../contracts/ai-vault-types'
import { matchAiVaultSessionCwdCandidates } from '../scanning/ai-vault-session-cwd-candidates'
import {
  buildAiVaultWorktreeCandidates,
  compareAiVaultWorktreeCandidates,
  liveTiedAiVaultWorktreeIds,
  type AiVaultSessionOwnerRepo,
  type AiVaultSessionOwnerWorkspace,
  type AiVaultWorktreeCandidate
} from './ai-vault-session-worktree-candidates'

export type AiVaultSessionWorktreeStatus = 'current' | 'active' | 'archived' | 'unavailable'

export type AiVaultSessionWorktreeInfo = {
  status: AiVaultSessionWorktreeStatus
  label: string
  path: string
  worktreeId?: string
  /** Live workspaces sharing `path` when nothing records which one owns the session; the active one first. */
  tiedWorktreeIds?: readonly string[]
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
      buildAiVaultWorktreeCandidates(worktrees, repos),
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
  if (activeWorktreeId && worktreeInfo?.tiedWorktreeIds?.includes(activeWorktreeId)) {
    return {
      ...worktreeInfo,
      tiedWorktreeIds: [
        activeWorktreeId,
        ...worktreeInfo.tiedWorktreeIds.filter((worktreeId) => worktreeId !== activeWorktreeId)
      ]
    }
  }
  if (!worktreeInfo?.worktreeId || worktreeInfo.worktreeId !== activeWorktreeId) {
    return worktreeInfo
  }
  return worktreeInfo.status === 'current' ? worktreeInfo : { ...worktreeInfo, status: 'current' }
}

function resolveWorktreeInfoFromCandidates(
  session: AiVaultSession,
  candidates: readonly AiVaultWorktreeCandidate[],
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
    return worktreeInfoFromCandidate(recorded)
  }

  if (!session.cwd) {
    return null
  }

  const matched = matchAiVaultSessionCwdCandidates(
    session,
    session.cwd,
    hostCandidates,
    paneOwnerWorkspaceId
      ? (left, right) =>
          compareAiVaultWorktreeCandidates(left, right) ||
          // Equal roots on one host cannot tell shared-path folder workspaces apart; the session's own pane can.
          Number(right.worktree.id === paneOwnerWorkspaceId) -
            Number(left.worktree.id === paneOwnerWorkspaceId)
      : compareAiVaultWorktreeCandidates
  )

  const best = matched[0]
  if (!best) {
    return {
      status: 'unavailable',
      label: aiVaultWorktreeCompactPath(session.cwd),
      path: session.cwd
    }
  }

  const tiedWorktreeIds =
    best.worktree.id === paneOwnerWorkspaceId ? [] : liveTiedAiVaultWorktreeIds(best, matched)
  if (tiedWorktreeIds.length > 1) {
    return {
      status: 'active',
      label: aiVaultWorktreeCompactPath(best.path),
      path: best.path,
      tiedWorktreeIds
    }
  }

  return worktreeInfoFromCandidate(best)
}

function worktreeInfoFromCandidate(
  candidate: AiVaultWorktreeCandidate
): AiVaultSessionWorktreeInfo {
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
      buildAiVaultWorktreeCandidates(args.worktrees, args.repos ?? [])
    ),
    args.activeWorktreeId
  )
}

function resolveWorktreeDisplayFromCandidates(
  session: AiVaultSession,
  candidates: readonly AiVaultWorktreeCandidate[],
  paneOwnerWorkspaceId?: string | null
): AiVaultSessionWorktreeInfo | null {
  const resolved = resolveWorktreeInfoFromCandidates(session, candidates, paneOwnerWorkspaceId)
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

/** Precompute candidates once and cache per-session ownership per pane-owner hint across streaming batches. */
export function createAiVaultSessionWorktreeResolver(args: {
  repos: readonly AiVaultSessionOwnerRepo[]
  worktrees: readonly AiVaultSessionOwnerWorkspace[]
}): (
  session: AiVaultSession,
  paneOwnerWorkspaceId?: string | null
) => AiVaultSessionWorktreeInfo | null {
  const candidates = buildAiVaultWorktreeCandidates(args.worktrees, args.repos)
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

export function canJumpToAiVaultSessionWorktree(
  worktreeInfo: AiVaultSessionWorktreeInfo | null
): boolean {
  return Boolean(
    worktreeInfo?.worktreeId &&
    worktreeInfo.status !== 'archived' &&
    worktreeInfo.status !== 'unavailable'
  )
}

/** Workspaces to resume the session in, best first. */
export function aiVaultSessionResumeWorktreeIds(
  worktreeInfo: AiVaultSessionWorktreeInfo | null
): readonly string[] {
  if (worktreeInfo?.worktreeId && canJumpToAiVaultSessionWorktree(worktreeInfo)) {
    return [worktreeInfo.worktreeId]
  }
  return worktreeInfo?.tiedWorktreeIds ?? []
}

export function aiVaultWorktreeCompactPath(pathValue: string): string {
  const parts = normalizeRuntimePathSeparators(pathValue).split('/').filter(Boolean)
  if (parts.length >= 2) {
    return parts.slice(-2).join('/')
  }
  return parts[0] ?? pathValue
}

function unavailableWorktreeInfo(pathValue: string): AiVaultSessionWorktreeInfo {
  return {
    status: 'unavailable',
    label: aiVaultWorktreeCompactPath(pathValue),
    path: pathValue
  }
}
