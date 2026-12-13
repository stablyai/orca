import {
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison
} from '../../file-access/cross-platform-path'
import type { ProjectHostSetup } from '../../project/project-types'
import type { AiVaultScope } from '../contracts/ai-vault-types'
import type { Worktree } from '../../worktree/types'
import { splitWorktreeIdForFilesystem } from '../../worktree/id'
import { toAiVaultProjectKey } from './ai-vault-project-key'
import { aiVaultWorkspaceScopeRoot } from './ai-vault-workspace-scope-root'

/** The setup facts a project scope reads; clients without the full projection pass just these. */
type ScopeProjectSetup = Pick<ProjectHostSetup, 'projectId' | 'repoId' | 'path'>

export function deriveAiVaultWorkspaceScopePaths(
  activeWorktree: Pick<
    Worktree,
    'id' | 'path' | 'priorWorktreeIds' | 'repoId' | 'taskFolderRoot'
  > | null,
  liveWorktrees: readonly Pick<Worktree, 'id' | 'path' | 'repoId'>[] = []
): string[] {
  if (!activeWorktree) {
    return []
  }

  return collectWorkspaceScopePaths(activeWorktree, liveWorktrees).paths
}

function collectWorkspaceScopePaths(
  activeWorktree: Pick<Worktree, 'id' | 'path' | 'priorWorktreeIds' | 'repoId' | 'taskFolderRoot'>,
  liveWorktrees: readonly Pick<Worktree, 'id' | 'path' | 'repoId'>[]
): ScopePathAccumulator {
  const accumulator = createScopePathAccumulator()
  addAiVaultWorkspaceScopePath(accumulator, aiVaultWorkspaceScopeRoot(activeWorktree))

  const priorWorktreeIds = activeWorktree.priorWorktreeIds ?? []
  // Built once instead of rescanning every live worktree per prior id.
  const claimedComparisonPaths =
    priorWorktreeIds.length > 0 ? buildClaimedComparisonPaths(liveWorktrees, activeWorktree) : null

  for (const priorWorktreeId of priorWorktreeIds) {
    const parsed = splitWorktreeIdForFilesystem(priorWorktreeId)
    if (!parsed || parsed.repoId !== activeWorktree.repoId) {
      continue
    }
    if (isAiVaultWorkspaceScopePathClaimed(parsed.worktreePath, claimedComparisonPaths)) {
      continue
    }
    addAiVaultWorkspaceScopePath(accumulator, parsed.worktreePath)
  }

  return accumulator
}

/** Include workspace/project paths so scoped scans can find sessions older than the global recency cap. */
export function deriveAiVaultScopeSessionPaths(
  activeWorktree: Pick<
    Worktree,
    'id' | 'path' | 'priorWorktreeIds' | 'projectId' | 'repoId' | 'taskFolderRoot'
  > | null,
  liveWorktrees: readonly Pick<
    Worktree,
    'id' | 'path' | 'projectId' | 'repoId' | 'taskFolderRoot'
  >[] = [],
  options: {
    scope?: AiVaultScope
    activeProjectKey?: string | null
    projectHostSetupProjection?: { setups: readonly ScopeProjectSetup[] }
  } = {}
): string[] {
  if (!activeWorktree) {
    return []
  }
  if (options.scope === 'workspace') {
    return deriveAiVaultWorkspaceScopePaths(activeWorktree, liveWorktrees)
  }
  // Carry workspace dedupe keys into the project pass instead of rescanning accepted paths.
  const accumulator = collectWorkspaceScopePaths(activeWorktree, liveWorktrees)
  const setupsByRepoId = buildProjectSetupsByRepoId(options.projectHostSetupProjection)
  for (const worktree of liveWorktrees) {
    if (
      worktree.repoId === activeWorktree.repoId ||
      worktreeProjectKey(worktree) === options.activeProjectKey ||
      (setupsByRepoId.get(worktree.repoId) ?? []).some(
        (setup) => worktreeProjectKey(setup, setup) === options.activeProjectKey
      )
    ) {
      addAiVaultWorkspaceScopePath(accumulator, aiVaultWorkspaceScopeRoot(worktree))
    }
  }
  for (const setup of options.projectHostSetupProjection?.setups ?? []) {
    if (worktreeProjectKey(setup, setup) === options.activeProjectKey) {
      addAiVaultWorkspaceScopePath(accumulator, setup.path)
    }
  }
  return accumulator.paths
}

function buildProjectSetupsByRepoId(projection?: {
  setups: readonly ScopeProjectSetup[]
}): Map<string, ScopeProjectSetup[]> {
  const setupsByRepoId = new Map<string, ScopeProjectSetup[]>()
  for (const setup of projection?.setups ?? []) {
    const setups: ScopeProjectSetup[] = setupsByRepoId.get(setup.repoId) ?? []
    setups.push(setup)
    setupsByRepoId.set(setup.repoId, setups)
  }
  return setupsByRepoId
}

function worktreeProjectKey(
  entry: Pick<Worktree, 'projectId' | 'repoId'> | { projectId?: string | null; repoId?: string },
  setup?: { projectId?: string | null; repoId?: string }
): string | null {
  return toAiVaultProjectKey(entry.projectId ?? setup?.projectId ?? null, entry.repoId)
}

/** Retain comparison keys to avoid quadratic NFC normalization on workspace switches. */
type ScopePathAccumulator = {
  paths: string[]
  comparisonKeys: Set<string>
}

function createScopePathAccumulator(): ScopePathAccumulator {
  return { paths: [], comparisonKeys: new Set() }
}

function addAiVaultWorkspaceScopePath(accumulator: ScopePathAccumulator, pathValue: string): void {
  const trimmedPath = pathValue.trim()
  if (!trimmedPath || !isRuntimePathAbsolute(trimmedPath)) {
    return
  }
  const comparisonPath = normalizeRuntimePathForComparison(trimmedPath)
  if (accumulator.comparisonKeys.has(comparisonPath)) {
    return
  }
  accumulator.comparisonKeys.add(comparisonPath)
  accumulator.paths.push(trimmedPath)
}

/** Exclude the active worktree up front so duplicate paths cannot mask another owner, regardless of ordering. */
function buildClaimedComparisonPaths(
  liveWorktrees: readonly Pick<Worktree, 'id' | 'path'>[],
  activeWorktree: Pick<Worktree, 'id'>
): Set<string> {
  const claimedPaths = new Set<string>()
  for (const worktree of liveWorktrees) {
    if (worktree.id === activeWorktree.id) {
      continue
    }
    const trimmedPath = worktree.path.trim()
    if (!trimmedPath || !isRuntimePathAbsolute(trimmedPath)) {
      continue
    }
    claimedPaths.add(normalizeRuntimePathForComparison(trimmedPath))
  }
  return claimedPaths
}

function isAiVaultWorkspaceScopePathClaimed(
  pathValue: string,
  claimedComparisonPaths: Set<string> | null
): boolean {
  const trimmedPath = pathValue.trim()
  if (!trimmedPath || !isRuntimePathAbsolute(trimmedPath) || !claimedComparisonPaths) {
    return false
  }
  // AI Vault sessions are keyed by cwd only, so any live worktree now owning this path wins.
  return claimedComparisonPaths.has(normalizeRuntimePathForComparison(trimmedPath))
}
