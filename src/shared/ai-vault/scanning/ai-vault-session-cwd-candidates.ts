import { parseWslUncPath } from '../../file-access/wsl-paths'
import {
  aiVaultSessionInScope,
  createAiVaultScopeCwdMatcher,
  sessionFileExecutionNamespace
} from './ai-vault-scope-cwd-match'
import type { AiVaultSession } from '../contracts/ai-vault-types'
import { normalizeRuntimePathForComparison } from '../../file-access/cross-platform-path'

type CwdCandidate = {
  normalizedPath: string
  ownsNormalizedCwd: (normalizedCwd: string, filePath?: string) => boolean
}

type SessionCwd = Pick<AiVaultSession, 'cwdAliases' | 'filePath'>

/** Sessions that share namespace, cwd and host aliases share one attribution. */
export function aiVaultSessionProjectCwdKey(
  session: Pick<AiVaultSession, 'cwd' | 'cwdAliases' | 'filePath'>
): string {
  return JSON.stringify([
    sessionFileExecutionNamespace(session.filePath),
    session.cwd,
    ...(session.cwdAliases ?? [])
  ])
}

/** Try cwd and host-reported symlink aliases, best match first. */
export function matchAiVaultSessionCwdCandidates<T extends CwdCandidate>(
  session: SessionCwd,
  cwd: string,
  candidates: readonly T[],
  compare: (left: T, right: T) => number
): T[] {
  return rankAiVaultSessionCwdCandidates(session, cwd, candidates, compare).matches
}

/** Expose ties before display-only tiebreakers choose the native jump target. */
export function rankAiVaultSessionCwdCandidates<T extends CwdCandidate>(
  session: SessionCwd,
  cwd: string,
  candidates: readonly T[],
  compare: (left: T, right: T) => number
): { matches: T[]; remainders: ReadonlyMap<T, number> } {
  const normalizedCwds = [cwd, ...(session.cwdAliases ?? [])].map(normalizeRuntimePathForComparison)
  const remainderByCandidate = new Map<T, number>()
  for (const candidate of candidates) {
    for (const normalizedCwd of normalizedCwds) {
      if (!candidate.ownsNormalizedCwd(normalizedCwd, session.filePath)) {
        continue
      }
      const remainder = normalizedCwd.length - candidate.normalizedPath.length
      const previous = remainderByCandidate.get(candidate)
      remainderByCandidate.set(
        candidate,
        previous === undefined ? remainder : Math.min(previous, remainder)
      )
    }
  }
  const matches = [...remainderByCandidate.keys()]
  // Symlinked roots have unrelated lengths. The shortest remainder identifies the closest root.
  matches.sort(
    session.cwdAliases?.length
      ? (left, right) =>
          (remainderByCandidate.get(left) ?? 0) - (remainderByCandidate.get(right) ?? 0) ||
          compare(left, right)
      : compare
  )
  return { matches, remainders: remainderByCandidate }
}

// A display tiebreaker or a Linux cwd shared by multiple distros cannot prove ownership.
export function hasAmbiguousSessionOwner<
  T extends { path: string; status: string; worktree: { id: string } }
>(
  session: AiVaultSession,
  best: T,
  matches: readonly T[],
  remainders: ReadonlyMap<T, number>,
  paneOwnerWorkspaceId?: string | null
): boolean {
  if (
    parseWslUncPath(best.path) &&
    !aiVaultSessionInScope(createAiVaultScopeCwdMatcher([best.path]), session)
  ) {
    return true
  }
  return (
    best.status === 'active' &&
    !paneOwnerWorkspaceId &&
    matches.some(
      (other) =>
        other.status === 'active' &&
        other.worktree.id !== best.worktree.id &&
        remainders.get(other) === remainders.get(best)
    )
  )
}
