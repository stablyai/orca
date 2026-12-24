import {
  confirmInboxImport,
  releaseWorkerClaim,
  rollbackInboxPath,
  startInboxImport,
  supersedeInboxImport,
  workerClaimedImport,
  type ImportRow
} from './external-worktree-import-batches'
import { normalizeRuntimePathForComparison } from '../../file-access/cross-platform-path'
import type { WorktreeVisibilityDefaults, Repo } from '../../repository/repo-types'
import type { DetectedWorktree, DetectedWorktreeListResult } from '../types'
import {
  effectiveExternalWorktreeVisibility,
  isLegacyRepoForExternalWorktreeVisibility
} from './external-worktree-visibility'

export function normalizeExternalWorktreeInboxPath(path: string): string {
  return normalizeRuntimePathForComparison(path)
}

export function mergeExternalWorktreeInboxPaths(
  existing: readonly string[] | undefined,
  additions: readonly string[]
): string[] {
  const seen = new Set((existing ?? []).map((path) => normalizeExternalWorktreeInboxPath(path)))
  const merged = [...(existing ?? [])]
  for (const path of additions) {
    const normalized = normalizeExternalWorktreeInboxPath(path)
    if (!normalized || seen.has(normalized)) {
      continue
    }
    seen.add(normalized)
    merged.push(path)
  }
  return merged
}

export function subtractExternalWorktreeInboxPaths(
  existing: readonly string[],
  removals: readonly string[]
): string[] {
  const removed = new Set(removals.map((path) => normalizeExternalWorktreeInboxPath(path)))
  return existing.filter((path) => !removed.has(normalizeExternalWorktreeInboxPath(path)))
}

/** Importing a checkout removed from Orca brings it back; only paths this update newly imports. */
export function forgottenPathsReleasedByImport(
  repo: Pick<Repo, 'forgottenWorktreePaths' | 'importedExternalWorktreePaths'>,
  updates: Pick<Repo, 'importedExternalWorktreePaths' | 'forgottenWorktreePaths'>
): Pick<Repo, 'forgottenWorktreePaths'> {
  // A forget writes both lists at once; its own forgotten list is the one to trim.
  const forgotten = updates.forgottenWorktreePaths ?? repo.forgottenWorktreePaths
  const newlyImported = updates.importedExternalWorktreePaths
    ? subtractExternalWorktreeInboxPaths(
        updates.importedExternalWorktreePaths,
        repo.importedExternalWorktreePaths ?? []
      )
    : []
  return newlyImported.length > 0 && forgotten?.length
    ? { forgottenWorktreePaths: subtractExternalWorktreeInboxPaths(forgotten, newlyImported) }
    : {}
}

/**
 * The import list a client read before choosing paths: main then applies only its change. A rollback
 * names the forgotten paths its import released, so any it un-imports are forgotten again.
 */
export type ExternalWorktreeImportBase = {
  importedExternalWorktreePathsBase?: string[]
  externalWorktreeImportId?: string
  forgottenWorktreePathsRestore?: string[]
  /** A reversible import takes precedence over a forgotten path only while imported. */
  preserveForgottenWorktreePaths?: true
}

export function isInboxImportConfirmation(updates: ExternalWorktreeImportBase): boolean {
  return !!updates.externalWorktreeImportId && Object.keys(updates).length === 1
}

function beginInboxImport(repo: ImportRow, id: string, additions: string[]): void {
  const forgotten = getNormalizedImportedPathSet(repo.forgottenWorktreePaths ?? [])
  const acknowledged = getNormalizedImportedPathSet(repo.externalWorktreeInboxBaselinePaths ?? [])
  const imported = getNormalizedImportedPathSet(repo.importedExternalWorktreePaths ?? [])
  for (const path of additions) {
    const key = normalizeExternalWorktreeInboxPath(path)
    startInboxImport(repo, id, key, {
      wasImported: imported.has(key),
      wasForgotten: forgotten.has(key),
      wasAcknowledged: acknowledged.has(key)
    })
  }
}

function rollbackInboxImport(
  repo: ImportRow,
  updates: ImportRow,
  id: string,
  paths: string[]
): string[] {
  const removals: string[] = []
  const restore: string[] = []
  const unacknowledge: string[] = []
  for (const path of paths) {
    const rollback = rollbackInboxPath(repo, id, normalizeExternalWorktreeInboxPath(path))
    if (rollback?.remove) {
      removals.push(path)
    }
    if (rollback?.restoreForgotten) {
      restore.push(path)
    }
    if (rollback?.restoreUnacknowledged) {
      unacknowledge.push(path)
    }
  }
  updates.externalWorktreeInboxBaselinePaths = subtractExternalWorktreeInboxPaths(
    repo.externalWorktreeInboxBaselinePaths ?? [],
    unacknowledge
  )
  if (restore.length) {
    updates.forgottenWorktreePaths = mergeExternalWorktreeInboxPaths(
      updates.forgottenWorktreePaths ?? repo.forgottenWorktreePaths,
      restore
    )
  }
  return removals
}

/** Returns false when only pending rollback state changed, so the caller can skip persistence. */
export function applyExternalWorktreeImport(
  repo: ImportRow,
  updates: ImportRow & ExternalWorktreeImportBase
): boolean {
  const base = updates.importedExternalWorktreePathsBase
  const id = updates.externalWorktreeImportId
  const restore = updates.forgottenWorktreePathsRestore
  const preserveForgotten = updates.preserveForgottenWorktreePaths
  if (id && isInboxImportConfirmation(updates)) {
    confirmInboxImport(repo, id)
    delete updates.externalWorktreeImportId
    return false
  }
  delete updates.importedExternalWorktreePathsBase
  delete updates.externalWorktreeImportId
  delete updates.forgottenWorktreePathsRestore
  delete updates.preserveForgottenWorktreePaths
  const next = updates.importedExternalWorktreePaths
  const imported = repo.importedExternalWorktreePaths ?? []
  const additions = next ? subtractExternalWorktreeInboxPaths(next, base ?? imported) : []
  let workerConfirmedPaths: string[] = []
  if (!id) {
    for (const path of additions) {
      if (preserveForgotten || !isExplicitlyImportedExternalWorktreePath(path, repo)) {
        supersedeInboxImport(repo, normalizeExternalWorktreeInboxPath(path), !!preserveForgotten)
      }
    }
  }
  if (base && next) {
    let removals = subtractExternalWorktreeInboxPaths(base, next)
    if (id && restore) {
      removals = rollbackInboxImport(repo, updates, id, removals)
    } else if (id) {
      beginInboxImport(repo, id, additions)
      updates.externalWorktreeInboxBaselinePaths = mergeExternalWorktreeInboxPaths(
        repo.externalWorktreeInboxBaselinePaths,
        additions
      )
    } else if (restore) {
      // Older sidebars send their entire previous baseline. Undo only this import's additions.
      if (updates.externalWorktreeInboxBaselinePaths) {
        updates.externalWorktreeInboxBaselinePaths = subtractExternalWorktreeInboxPaths(
          repo.externalWorktreeInboxBaselinePaths ?? [],
          subtractExternalWorktreeInboxPaths(removals, updates.externalWorktreeInboxBaselinePaths)
        )
      }
      workerConfirmedPaths = removals.filter((path) =>
        workerClaimedImport(repo, normalizeExternalWorktreeInboxPath(path))
      )
      removals = subtractExternalWorktreeInboxPaths(removals, workerConfirmedPaths)
    }
    for (const path of removals) {
      releaseWorkerClaim(repo, normalizeExternalWorktreeInboxPath(path))
    }
    if (
      preserveForgotten &&
      !removals.length &&
      additions.every((path) => isExplicitlyImportedExternalWorktreePath(path, repo))
    ) {
      delete updates.importedExternalWorktreePaths
      return Object.keys(updates).length > 0
    }
    updates.importedExternalWorktreePaths = subtractExternalWorktreeInboxPaths(
      mergeExternalWorktreeInboxPaths(imported, additions),
      removals
    )
  }
  if (!preserveForgotten) {
    Object.assign(updates, forgottenPathsReleasedByImport(repo, updates))
  }
  if (!id && restore?.length) {
    const remaining = updates.importedExternalWorktreePaths ?? imported
    const reForgotten = subtractExternalWorktreeInboxPaths(
      restore,
      subtractExternalWorktreeInboxPaths(remaining, workerConfirmedPaths)
    )
    if (reForgotten.length) {
      updates.forgottenWorktreePaths = mergeExternalWorktreeInboxPaths(
        updates.forgottenWorktreePaths ?? repo.forgottenWorktreePaths,
        reForgotten
      )
    }
  }
  return true
}

export function getHiddenExternalWorktrees(
  detected: DetectedWorktreeListResult | undefined
): DetectedWorktree[] {
  if (detected?.authoritative !== true) {
    return []
  }
  return detected.worktrees.filter(
    (worktree) => !worktree.visible && isUserFacingExternalWorktree(worktree)
  )
}

function isUserFacingExternalWorktree(worktree: DetectedWorktree): boolean {
  // Agent plumbing stays outside discovery even when its separate visibility policy shows it.
  return (
    !worktree.selectedCheckout &&
    worktree.ownership !== 'orca-managed' &&
    worktree.ownership !== 'agent-scratch'
  )
}

// Keep per-path recovery available when either visibility policy is off.
function isImportableExternalWorktree(worktree: DetectedWorktree): boolean {
  return !worktree.selectedCheckout && worktree.ownership !== 'orca-managed'
}

export function getHiddenImportableExternalWorktrees(
  detected: DetectedWorktreeListResult | undefined
): DetectedWorktree[] {
  if (detected?.authoritative !== true) {
    return []
  }
  return detected.worktrees.filter(
    (worktree) => !worktree.visible && isImportableExternalWorktree(worktree)
  )
}

export function getVisibleNonOrcaWorktrees(
  detected: DetectedWorktreeListResult | undefined
): DetectedWorktree[] {
  if (detected?.authoritative !== true) {
    return []
  }
  return detected.worktrees.filter(
    (worktree) =>
      worktree.visible && !worktree.selectedCheckout && worktree.ownership !== 'orca-managed'
  )
}

export function isExternalWorktreeDiscoverySuppressed(
  repo: Pick<Repo, 'externalWorktreeDiscoverySuppressedAt'>
): boolean {
  return typeof repo.externalWorktreeDiscoverySuppressedAt === 'number'
}

export function hasCompletedInitialExternalWorktreeImportPrompt(
  repo: Pick<Repo, 'externalWorktreeVisibilityPromptDismissedAt'>
): boolean {
  return typeof repo.externalWorktreeVisibilityPromptDismissedAt === 'number'
}

export function shouldOfferNewExternalWorktreeInbox(
  repo: Repo,
  defaults?: WorktreeVisibilityDefaults
): boolean {
  if (isExternalWorktreeDiscoverySuppressed(repo)) {
    return false
  }
  if (!hasCompletedInitialExternalWorktreeImportPrompt(repo)) {
    return false
  }
  return (
    effectiveExternalWorktreeVisibility(
      repo,
      isLegacyRepoForExternalWorktreeVisibility(repo),
      defaults
    ) === 'hide'
  )
}

export function getNewExternalWorktreeInboxWorktrees(
  detected: DetectedWorktreeListResult | undefined,
  repo: Repo,
  defaults?: WorktreeVisibilityDefaults
): DetectedWorktree[] {
  if (!shouldOfferNewExternalWorktreeInbox(repo, defaults)) {
    return []
  }
  const baseline = getNormalizedImportedPathSet(repo.externalWorktreeInboxBaselinePaths ?? [])
  return getHiddenExternalWorktrees(detected).filter(
    (worktree) => !baseline.has(normalizeExternalWorktreeInboxPath(worktree.path))
  )
}

// Why: listings check every worktree against the same repo array; rescanning it was O(n²) at fleet scale.
const normalizedImportedPathSets = new WeakMap<readonly string[], ReadonlySet<string>>()

function getNormalizedImportedPathSet(paths: readonly string[]): ReadonlySet<string> {
  let normalized = normalizedImportedPathSets.get(paths)
  if (!normalized) {
    normalized = new Set(paths.map((path) => normalizeExternalWorktreeInboxPath(path)))
    normalizedImportedPathSets.set(paths, normalized)
  }
  return normalized
}

export function isExplicitlyImportedExternalWorktreePath(
  worktreePath: string,
  repo: { importedExternalWorktreePaths?: readonly string[] }
): boolean {
  const paths = repo.importedExternalWorktreePaths
  if (!paths || paths.length === 0) {
    return false
  }
  return getNormalizedImportedPathSet(paths).has(normalizeExternalWorktreeInboxPath(worktreePath))
}
