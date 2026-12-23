import { sessionFileExecutionNamespace } from './ai-vault-scope-cwd-match'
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

/** Shortest unmatched suffix per root. The same directory can have aliases of different lengths. */
export function aiVaultSessionCwdRemainders<T extends CwdCandidate>(
  session: SessionCwd,
  cwd: string,
  candidates: readonly T[]
): ReadonlyMap<T, number> {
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
  return remainderByCandidate
}

/** Try cwd and host-reported symlink aliases, best match first. */
export function matchAiVaultSessionCwdCandidates<T extends CwdCandidate>(
  session: SessionCwd,
  cwd: string,
  candidates: readonly T[],
  compare: (left: T, right: T) => number
): T[] {
  const remainderByCandidate = aiVaultSessionCwdRemainders(session, cwd, candidates)
  const matches = [...remainderByCandidate.keys()]
  if (!session.cwdAliases?.length) {
    return matches.sort(compare)
  }
  return matches.sort(
    (left, right) =>
      (remainderByCandidate.get(left) ?? 0) - (remainderByCandidate.get(right) ?? 0) ||
      compare(left, right)
  )
}
