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

export function areExternalWorktreeInboxPathsEqual(leftPath: string, rightPath: string): boolean {
  return (
    normalizeExternalWorktreeInboxPath(leftPath) === normalizeExternalWorktreeInboxPath(rightPath)
  )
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

type ImportRow = Pick<
  Repo,
  'importedExternalWorktreePaths' | 'forgottenWorktreePaths' | 'externalWorktreeInboxBaselinePaths'
>

type InboxImport = { id: string; wasForgotten: boolean; wasAcknowledged: boolean }

// A removed import can still own its changes to the forgotten and acknowledged lists.
const inboxImports = new WeakMap<ImportRow, Map<string, InboxImport>>()

function trackInboxImports(repo: ImportRow, updates: ImportRow, id: string | undefined): void {
  const previous = inboxImports.get(repo)
  if (!previous?.size && !id) {
    return
  }
  const owners = previous ?? new Map<string, InboxImport>()
  const imported = getNormalizedImportedPathSet(repo.importedExternalWorktreePaths ?? [])
  const acknowledged = getNormalizedImportedPathSet(repo.externalWorktreeInboxBaselinePaths ?? [])
  const next = updates.importedExternalWorktreePaths
    ? getNormalizedImportedPathSet(updates.importedExternalWorktreePaths)
    : imported
  const baseline = updates.externalWorktreeInboxBaselinePaths
    ? getNormalizedImportedPathSet(updates.externalWorktreeInboxBaselinePaths)
    : acknowledged
  // Keep at most one batch per imported or acknowledged path.
  for (const key of owners.keys()) {
    if (!next.has(key) && !baseline.has(key)) {
      owners.delete(key)
    }
  }
  if (next === imported) {
    return
  }
  const forgotten = getNormalizedImportedPathSet(repo.forgottenWorktreePaths ?? [])
  for (const key of next) {
    if (imported.has(key)) {
      continue
    }
    if (id) {
      owners.set(key, {
        id,
        wasForgotten: forgotten.has(key),
        wasAcknowledged: acknowledged.has(key)
      })
    } else {
      owners.delete(key)
    }
  }
  inboxImports.set(repo, owners)
}

/**
 * Applies an import-list write to the saved row. With its base, only the paths the write adds or
 * drops apply, so a stale copy cannot re-add a checkout forgotten since.
 */
export function applyExternalWorktreeImport(
  repo: ImportRow,
  updates: ImportRow & ExternalWorktreeImportBase
): void {
  const base = updates.importedExternalWorktreePathsBase
  const id = updates.externalWorktreeImportId
  let restore = updates.forgottenWorktreePathsRestore
  const preserveForgotten = updates.preserveForgottenWorktreePaths
  delete updates.importedExternalWorktreePathsBase
  delete updates.externalWorktreeImportId
  delete updates.forgottenWorktreePathsRestore
  delete updates.preserveForgottenWorktreePaths
  const next = updates.importedExternalWorktreePaths
  if (base && next) {
    const additions = subtractExternalWorktreeInboxPaths(next, base)
    let removals = subtractExternalWorktreeInboxPaths(base, next)
    if (id && restore) {
      const owners = inboxImports.get(repo)
      const owner = (path: string) => owners?.get(normalizeExternalWorktreeInboxPath(path))
      removals = removals.filter((path) => owner(path)?.id === id)
      restore = removals.filter((path) => owner(path)?.wasForgotten)
      updates.externalWorktreeInboxBaselinePaths = subtractExternalWorktreeInboxPaths(
        repo.externalWorktreeInboxBaselinePaths ?? [],
        removals.filter((path) => !owner(path)?.wasAcknowledged)
      )
      for (const path of removals) {
        owners?.delete(normalizeExternalWorktreeInboxPath(path))
      }
    } else if (id) {
      updates.externalWorktreeInboxBaselinePaths = mergeExternalWorktreeInboxPaths(
        repo.externalWorktreeInboxBaselinePaths,
        additions
      )
    }
    updates.importedExternalWorktreePaths = subtractExternalWorktreeInboxPaths(
      mergeExternalWorktreeInboxPaths(repo.importedExternalWorktreePaths, additions),
      removals
    )
  }
  if (updates.importedExternalWorktreePaths || updates.externalWorktreeInboxBaselinePaths) {
    trackInboxImports(repo, updates, id)
  }
  if (!preserveForgotten) {
    Object.assign(updates, forgottenPathsReleasedByImport(repo, updates))
  }
  // Merged, so a forget made since is kept; a path imported again since stays imported.
  const reForgotten = subtractExternalWorktreeInboxPaths(
    restore ?? [],
    updates.importedExternalWorktreePaths ?? repo.importedExternalWorktreePaths ?? []
  )
  if (reForgotten.length > 0) {
    updates.forgottenWorktreePaths = mergeExternalWorktreeInboxPaths(
      updates.forgottenWorktreePaths ?? repo.forgottenWorktreePaths,
      reForgotten
    )
  }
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

export function getVisibleExternalWorktrees(
  detected: DetectedWorktreeListResult | undefined
): DetectedWorktree[] {
  if (detected?.authoritative !== true) {
    return []
  }
  return detected.worktrees.filter(
    (worktree) => worktree.visible && isUserFacingExternalWorktree(worktree)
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
  const baseline = new Set(
    (repo.externalWorktreeInboxBaselinePaths ?? []).map((path) =>
      normalizeExternalWorktreeInboxPath(path)
    )
  )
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
