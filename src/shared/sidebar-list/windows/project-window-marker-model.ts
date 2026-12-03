import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { Repo } from '../../repository/repo-types'
import {
  projectIdentityOf,
  workspaceIdentityOf,
  type ProjectIdentity
} from '../../window-ownership/window-claims'
import {
  ownerWindowKeyOfWorkspaceIdentity,
  type PoppedProjectWindowEntry,
  type WindowOwnershipLookup
} from '../../window-ownership/window-ownership-lookup'
import type { Worktree } from '../../worktree/types'
import type { HostSectionRow } from '../hosts/host-section-rows'
import type {
  GroupHeaderRow,
  ProjectWindowMarkerRow,
  ProjectWindowMarkerWorktreeRef
} from '../row-types'

export type ForeignProjectMarkerContext = {
  readonly foreignProjectWindows: readonly PoppedProjectWindowEntry[]
  readonly foreignProjectWindowKeys: ReadonlySet<string>
  readonly foreignProjectById: ReadonlyMap<ProjectIdentity, PoppedProjectWindowEntry>
  readonly worktreeRefsByProjectWindow: ReadonlyMap<string, ProjectWindowMarkerWorktreeRef[]>
  readonly resolveRepoForHost: (hostId: ExecutionHostId, repoId: string) => Repo | undefined
  readonly buildProjectMarkerRow: (
    entry: PoppedProjectWindowEntry,
    overrides?: {
      readonly repo?: Repo
      readonly label?: string
      readonly projectGroupDepth?: number
      readonly hostContextLabel?: string
    }
  ) => ProjectWindowMarkerRow
  readonly isOwnedByForeignProject: (row: Extract<HostSectionRow, { type: 'item' }>) => boolean
}

export function buildForeignProjectMarkerContext(args: {
  readonly lookup: WindowOwnershipLookup
  readonly thisWindowKey: string
  readonly visibleWorktrees: readonly Worktree[]
  readonly repoMap: ReadonlyMap<string, Repo>
  readonly repos?: readonly Repo[]
  readonly hostLabelById?: ReadonlyMap<string, string>
}): ForeignProjectMarkerContext | null {
  const foreignProjectWindows: PoppedProjectWindowEntry[] = []
  const foreignProjectWindowKeys = new Set<string>()
  const foreignProjectById = new Map<ProjectIdentity, PoppedProjectWindowEntry>()
  for (const entry of args.lookup.orderedProjectWindows) {
    if (entry.windowKey === args.thisWindowKey) {
      continue
    }
    foreignProjectWindows.push(entry)
    foreignProjectWindowKeys.add(entry.windowKey)
    foreignProjectById.set(projectIdentityOf(entry.claim.hostId, entry.claim.repoId), entry)
  }
  if (foreignProjectWindows.length === 0) {
    return null
  }

  const repoByHostAndId = new Map<ProjectIdentity, Repo>()
  const hostCountByRepoId = new Map<string, number>()
  if (args.repos) {
    for (const repo of args.repos) {
      const hostId = getRepoExecutionHostId(repo)
      const key = projectIdentityOf(hostId, repo.id)
      if (!repoByHostAndId.has(key)) {
        repoByHostAndId.set(key, repo)
        hostCountByRepoId.set(repo.id, (hostCountByRepoId.get(repo.id) ?? 0) + 1)
      }
    }
  }
  const resolveRepoForHost = (hostId: ExecutionHostId, repoId: string): Repo | undefined =>
    repoByHostAndId.get(projectIdentityOf(hostId, repoId)) ?? args.repoMap.get(repoId)

  const worktreeRefsByProjectWindow = new Map<string, ProjectWindowMarkerWorktreeRef[]>()
  for (const worktree of args.visibleWorktrees) {
    const repo = args.repoMap.get(worktree.repoId)
    const hostId = getWorktreeExecutionHostId(worktree, repo, LOCAL_EXECUTION_HOST_ID)
    const ownerKey = ownerWindowKeyOfWorkspaceIdentity(
      args.lookup,
      workspaceIdentityOf(hostId, worktree.id)
    )
    if (!foreignProjectWindowKeys.has(ownerKey)) {
      continue
    }
    const list = worktreeRefsByProjectWindow.get(ownerKey)
    if (list) {
      list.push({ worktreeId: worktree.id, hostId })
    } else {
      worktreeRefsByProjectWindow.set(ownerKey, [{ worktreeId: worktree.id, hostId }])
    }
  }

  const buildProjectMarkerRow: ForeignProjectMarkerContext['buildProjectMarkerRow'] = (
    entry,
    overrides
  ) => {
    const repo = overrides?.repo ?? resolveRepoForHost(entry.claim.hostId, entry.claim.repoId)
    const label = overrides?.label?.trim() || repo?.displayName?.trim() || entry.claim.repoId
    const isMultiHostRepo = (hostCountByRepoId.get(entry.claim.repoId) ?? 0) > 1
    const hostContextLabel =
      overrides?.hostContextLabel ??
      (isMultiHostRepo ? args.hostLabelById?.get(entry.claim.hostId) : undefined)
    return {
      type: 'project-window-marker',
      key: `project-window:${entry.windowKey}`,
      windowKey: entry.windowKey,
      windowNumber: entry.windowNumber,
      hostId: entry.claim.hostId,
      repoId: entry.claim.repoId,
      repo,
      label,
      ...(overrides?.projectGroupDepth !== undefined
        ? { projectGroupDepth: overrides.projectGroupDepth }
        : {}),
      ...(hostContextLabel ? { hostContextLabel } : {}),
      worktreeRefs: worktreeRefsByProjectWindow.get(entry.windowKey) ?? []
    }
  }

  const isOwnedByForeignProject = (row: Extract<HostSectionRow, { type: 'item' }>): boolean => {
    const hostId = getWorktreeExecutionHostId(row.worktree, row.repo, LOCAL_EXECUTION_HOST_ID)
    const ownerKey = ownerWindowKeyOfWorkspaceIdentity(
      args.lookup,
      workspaceIdentityOf(hostId, row.worktree.id)
    )
    return foreignProjectWindowKeys.has(ownerKey)
  }

  return {
    foreignProjectWindows,
    foreignProjectWindowKeys,
    foreignProjectById,
    worktreeRefsByProjectWindow,
    resolveRepoForHost,
    buildProjectMarkerRow,
    isOwnedByForeignProject
  }
}

function isProjectGroupContainerHeader(row: HostSectionRow): row is GroupHeaderRow {
  return row.type === 'header' && row.projectGroup !== undefined && row.repo === undefined
}

/** Drop project-group headers left with no visible descendants after W23 filtering hides popped-out projects. */
export function pruneEmptyProjectGroupHeaders(rows: HostSectionRow[]): HostSectionRow[] {
  const keep = Array.from({ length: rows.length }, () => true)
  const stack: { index: number; depth: number; hasContent: boolean }[] = []

  const closeDeeperThan = (minDepth: number): void => {
    while (stack.length > 0 && (stack.at(-1)?.depth ?? -1) >= minDepth) {
      const top = stack.pop()
      if (!top) {
        break
      }
      if (!top.hasContent) {
        keep[top.index] = false
      } else {
        const parent = stack.at(-1)
        if (parent) {
          parent.hasContent = true
        }
      }
    }
  }

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row.type === 'host-header') {
      closeDeeperThan(0)
      continue
    }
    if (isProjectGroupContainerHeader(row)) {
      const depth = row.projectGroupDepth ?? 0
      closeDeeperThan(depth)
      stack.push({ index: i, depth, hasContent: false })
      continue
    }
    const parent = stack.at(-1)
    if (parent) {
      parent.hasContent = true
    }
  }
  closeDeeperThan(0)

  let dropped = false
  for (let i = 0; i < keep.length; i += 1) {
    if (!keep[i]) {
      dropped = true
      break
    }
  }
  return dropped ? rows.filter((_, index) => keep[index]) : rows
}
