import {
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison
} from '../../file-access/cross-platform-path'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { ProjectHostSetup } from '../../project/project-types'
import { AI_VAULT_SCOPE_PATHS_MAX_COUNT, type AiVaultScope } from '../contracts/ai-vault-types'
import type { Worktree } from '../../worktree/types'
import {
  aiVaultPriorWorktreePaths,
  historyPathClaimed,
  sessionHistoryPathKey
} from './ai-vault-prior-worktree-paths'
import { toAiVaultProjectKey } from './ai-vault-project-key'
import { aiVaultWorkspaceScopeRoot } from './ai-vault-workspace-scope-root'

/** The setup facts a project scope reads; clients without the full projection pass just these. */
type ScopeProjectSetup = Pick<ProjectHostSetup, 'projectId' | 'repoId' | 'path'> & {
  hostId?: ExecutionHostId
}
type ScopeWorktree = Pick<
  Worktree,
  | 'id'
  | 'hostId'
  | 'path'
  | 'priorWorktreeIds'
  | 'linkedSessionPaths'
  | 'repoId'
  | 'taskFolderRoot'
  | 'projectId'
>

export function deriveAiVaultWorkspaceScopePaths(
  activeWorktree: ScopeWorktree | null,
  liveWorktrees: readonly ScopeWorktree[] = []
): string[] {
  if (!activeWorktree) {
    return []
  }

  return deriveAiVaultScopeSessionPaths(activeWorktree, liveWorktrees, { scope: 'workspace' })
}

function collectWorkspaceScopePaths(
  activeWorktree: ScopeWorktree,
  liveWorktrees: readonly ScopeWorktree[],
  setups: readonly ScopeProjectSetup[] = []
): {
  accumulator: ScopePathAccumulator
  isClaimed: (owner: ScopeWorktree, pathValue: string, explicit: boolean) => boolean
} {
  const accumulator = createScopePathAccumulator()
  addAiVaultWorkspaceScopePath(accumulator, aiVaultWorkspaceScopeRoot(activeWorktree))
  // A project can span hosts. Only registrations on the history owner's host compete.
  const byHost = new Map<ExecutionHostId, Set<string>>()
  const isClaimed = (owner: ScopeWorktree, pathValue: string, explicit: boolean): boolean => {
    const host = scopeHost(owner)
    let paths = byHost.get(host)
    if (!paths) {
      paths = buildClaimedComparisonPaths(liveWorktrees, activeWorktree, setups, host)
      byHost.set(host, paths)
    }
    return historyPathClaimed(paths, pathValue.trim(), explicit)
  }
  return { accumulator, isClaimed }
}

function addPriorWorktreeScopePaths(
  accumulator: ScopePathAccumulator,
  worktree: ScopeWorktree,
  isClaimed: (owner: ScopeWorktree, pathValue: string, explicit: boolean) => boolean,
  maxPaths = Infinity
): void {
  for (const priorPath of aiVaultPriorWorktreePaths(worktree)) {
    if (accumulator.paths.length >= maxPaths) {
      return
    }
    if (
      !isClaimed(worktree, priorPath, worktree.linkedSessionPaths?.includes(priorPath) === true)
    ) {
      addAiVaultWorkspaceScopePath(accumulator, priorPath)
    }
  }
}

/** Include workspace/project paths so scoped scans can find sessions older than the global recency cap. */
export function deriveAiVaultScopeSessionPaths(
  activeWorktree: ScopeWorktree | null,
  liveWorktrees: readonly ScopeWorktree[] = [],
  options: {
    scope?: AiVaultScope
    activeProjectKey?: string | null
    projectHostSetupProjection?: { setups: readonly ScopeProjectSetup[] }
  } = {}
): string[] {
  if (!activeWorktree) {
    return []
  }
  // Carry workspace dedupe keys into the project pass instead of rescanning accepted paths.
  const { accumulator, isClaimed } = collectWorkspaceScopePaths(
    activeWorktree,
    liveWorktrees,
    options.projectHostSetupProjection?.setups
  )
  if (options.scope === 'workspace') {
    addPriorWorktreeScopePaths(accumulator, activeWorktree, isClaimed)
    return accumulator.paths
  }
  const setupsByRepoId = buildProjectSetupsByRepoId(options.projectHostSetupProjection)
  const projectWorktrees: (typeof liveWorktrees)[number][] = []
  for (const worktree of liveWorktrees) {
    if (
      worktree.repoId === activeWorktree.repoId ||
      worktreeProjectKey(worktree) === options.activeProjectKey ||
      (setupsByRepoId.get(worktree.repoId) ?? []).some(
        (setup) => worktreeProjectKey(setup, setup) === options.activeProjectKey
      )
    ) {
      addAiVaultWorkspaceScopePath(accumulator, aiVaultWorkspaceScopeRoot(worktree))
      if (worktree.id !== activeWorktree.id) {
        projectWorktrees.push(worktree)
      }
    }
  }
  for (const setup of options.projectHostSetupProjection?.setups ?? []) {
    if (worktreeProjectKey(setup, setup) === options.activeProjectKey) {
      addAiVaultWorkspaceScopePath(accumulator, setup.path)
    }
  }
  // Prior checkouts only fill spare slots so they never displace live paths or push a host past its cap.
  addPriorWorktreeScopePaths(accumulator, activeWorktree, isClaimed, AI_VAULT_SCOPE_PATHS_MAX_COUNT)
  for (const worktree of projectWorktrees) {
    addPriorWorktreeScopePaths(accumulator, worktree, isClaimed, AI_VAULT_SCOPE_PATHS_MAX_COUNT)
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

function scopeHost(row: { hostId?: ExecutionHostId }): ExecutionHostId {
  return normalizeExecutionHostId(row.hostId) ?? LOCAL_EXECUTION_HOST_ID
}

/** Exclude the active worktree up front so duplicate paths cannot mask another owner, regardless of ordering. */
function buildClaimedComparisonPaths(
  liveWorktrees: readonly ScopeWorktree[],
  activeWorktree: Pick<Worktree, 'id'>,
  setups: readonly ScopeProjectSetup[],
  host: ExecutionHostId
): Set<string> {
  const claimedPaths = new Set<string>()
  for (const setup of setups) {
    if (scopeHost(setup) === host) {
      claimedPaths.add(sessionHistoryPathKey(setup.path))
    }
  }
  for (const worktree of liveWorktrees) {
    if (scopeHost(worktree) !== host || worktree.id === activeWorktree.id) {
      continue
    }
    if (worktree.taskFolderRoot) {
      claimedPaths.add(sessionHistoryPathKey(worktree.taskFolderRoot))
    }
    const trimmedPath = worktree.path.trim()
    if (!trimmedPath || !isRuntimePathAbsolute(trimmedPath)) {
      continue
    }
    claimedPaths.add(sessionHistoryPathKey(trimmedPath))
  }
  return claimedPaths
}
