import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../project/project-types'
import type { Repo } from '../../repository/repo-types'
import { parseWslUncPath } from '../../file-access/wsl-paths'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '../../file-access/cross-platform-path'
import { isRepoKeyedProjectId } from '../../project/host-setup/project-host-setup-projection'
import {
  getProjectSetupExecutionSurface,
  isProjectGroupingMode,
  normalizeProjectGroupingSettings,
  resolveProjectGroupingMode,
  type ProjectGroupingSettings
} from '../../project/grouping/project-grouping-settings'

/** The project fields grouping reads. */
export type ProjectSectionProject = Pick<Project, 'id' | 'displayName'>

/** The host-setup fields grouping and host labels read. */
export type ProjectSectionSetup = Pick<
  ProjectHostSetup,
  'id' | 'projectId' | 'hostId' | 'repoId' | 'path' | 'displayName' | 'setupMethod'
> &
  Partial<Pick<ProjectHostSetup, 'kind' | 'connectionId' | 'executionHostId'>>

export type ProjectGroupingModel = {
  projects: readonly Project[]
  projectHostSetups: readonly ProjectHostSetup[]
  /** The viewer's own grouping choices; each viewer passes its own. */
  groupingSettings?: ProjectGroupingSettings
}

/** What grouping reads of a model; a paired phone receives only this much. */
export type ProjectSectionModel = {
  projects: readonly ProjectSectionProject[]
  projectHostSetups: readonly ProjectSectionSetup[]
  groupingSettings?: ProjectGroupingSettings
}

export type ProjectGroupingIndex = {
  projectById: Map<string, ProjectSectionProject>
  setupByRepoId: Map<string, ProjectSectionSetup>
  setups: readonly ProjectSectionSetup[]
  /** Every setup per repo id (one id can sit on several hosts); built on first configured lookup. */
  setupsByRepoId?: Map<string, ProjectSectionSetup[]>
  groupingSettings: ProjectGroupingSettings | undefined
  /** Surfaces holding 2+ clones; only read for checkouts with no resolved mode. */
  legacySplitSurfaceKeys: Set<string>
}

/** The repo fields section grouping, labelling and ordering read. */
export type ProjectSectionRepo = {
  id: string
  displayName: string
  path: string
  addedAt?: number
  connectionId?: string | null
  executionHostId?: ExecutionHostId | null
}

/** One project section: its rows, the repo that anchors its header, and every repo it holds. */
export type ProjectSectionEntry<Item, R extends ProjectSectionRepo = Repo> = {
  label: string
  items: Item[]
  /** Owning-project activity, when display placement files rows under another project. */
  activityItems?: readonly Item[]
  /** Membership before filters, pinning and placement under another project. */
  workspaceCount?: number
  repo?: R
  repoIds: Set<string>
}

const projectGroupingIndexCache = new WeakMap<ProjectSectionModel, ProjectGroupingIndex | null>()

// Why: provisioned and folder setups are not independent Git checkouts.
function isDistinctUserCheckout(setup: ProjectSectionSetup): boolean {
  return setup.setupMethod !== 'provisioned' && setup.kind !== 'folder'
}

// Why: execution target and filesystem namespace independently identify a surface.
function getProjectSetupSurfaceKey(setup: ProjectSectionSetup): string {
  return `${setup.projectId}::${setup.hostId}::${getProjectSetupExecutionSurface(setup)}::${getPathSurface(setup)}`
}

// Why: projection twins differ by row identity, not checkout directory.
function getCheckoutIdentity(setup: ProjectSectionSetup): string {
  return normalizeRuntimePathForComparison(setup.path.trim()) || setup.repoId || setup.id
}

function getPathSurface(setup: ProjectSectionSetup): string {
  const wslPath = parseWslUncPath(setup.path)
  if (wslPath) {
    return `wsl:${wslPath.distro.toLowerCase()}`
  }
  if (isWindowsAbsolutePathLike(setup.path)) {
    return 'windows-host'
  }
  return 'default'
}

export function buildProjectGroupingIndex(
  model?: ProjectSectionModel
): ProjectGroupingIndex | null {
  if (!model) {
    return null
  }
  const cached = projectGroupingIndexCache.get(model)
  if (cached !== undefined) {
    return cached
  }
  const projects = model.projects ?? []
  const projectHostSetups = model.projectHostSetups ?? []
  if (projects.length === 0 || projectHostSetups.length === 0) {
    projectGroupingIndexCache.set(model, null)
    return null
  }
  const groupingSettings = normalizeProjectGroupingSettings(model.groupingSettings)
  const checkoutsByProjectSurface = new Map<string, Set<string>>()
  // Why: an override moves only its own checkout, so the legacy clone count still includes it.
  const legacyCheckouts = isProjectGroupingMode(groupingSettings?.mode) ? [] : projectHostSetups
  for (const setup of legacyCheckouts) {
    if (!isDistinctUserCheckout(setup)) {
      continue
    }
    const key = getProjectSetupSurfaceKey(setup)
    const existing = checkoutsByProjectSurface.get(key)
    if (existing) {
      existing.add(getCheckoutIdentity(setup))
    } else {
      checkoutsByProjectSurface.set(key, new Set([getCheckoutIdentity(setup)]))
    }
  }
  const legacySplitSurfaceKeys = new Set<string>()
  for (const [surfaceKey, checkouts] of checkoutsByProjectSurface) {
    if (checkouts.size > 1) {
      legacySplitSurfaceKeys.add(surfaceKey)
    }
  }
  const projectById = new Map<string, ProjectSectionProject>()
  for (let i = 0; i < projects.length; i += 1) {
    projectById.set(projects[i].id, projects[i])
  }
  const setupByRepoId = new Map<string, ProjectSectionSetup>()
  for (let i = 0; i < projectHostSetups.length; i += 1) {
    setupByRepoId.set(projectHostSetups[i].repoId, projectHostSetups[i])
  }
  const index: ProjectGroupingIndex = {
    projectById,
    setupByRepoId,
    setups: projectHostSetups,
    groupingSettings,
    legacySplitSurfaceKeys
  }
  projectGroupingIndexCache.set(model, index)
  return index
}

/** Whether the checkout heads its own group; every grouping caller, including Settings, follows this rule. */
export function isCheckoutScopedProjectSetup(
  setup: ProjectSectionSetup,
  projectIndex: ProjectGroupingIndex
): boolean {
  // Explicit folder links stay together regardless of Git checkout grouping.
  if (setup.kind === 'folder' || isRepoKeyedProjectId(setup.projectId)) {
    return false
  }
  const mode = resolveProjectGroupingMode(setup, projectIndex.groupingSettings)
  if (mode !== undefined) {
    return mode === 'separate'
  }
  return (
    isDistinctUserCheckout(setup) &&
    projectIndex.legacySplitSurfaceKeys.has(getProjectSetupSurfaceKey(setup))
  )
}

function getSetupsByRepoId(projectIndex: ProjectGroupingIndex): Map<string, ProjectSectionSetup[]> {
  if (projectIndex.setupsByRepoId) {
    return projectIndex.setupsByRepoId
  }
  const setupsByRepoId = new Map<string, ProjectSectionSetup[]>()
  for (const setup of projectIndex.setups) {
    const sameRepo = setupsByRepoId.get(setup.repoId)
    if (sameRepo) {
      sameRepo.push(setup)
    } else {
      setupsByRepoId.set(setup.repoId, [setup])
    }
  }
  projectIndex.setupsByRepoId = setupsByRepoId
  return setupsByRepoId
}

// Why: with settings, split a repo id when any of its setups is (as Settings does); unset keeps main's per-registration answer.
function isCheckoutScopedRepo(
  repoId: string,
  setup: ProjectSectionSetup,
  projectIndex: ProjectGroupingIndex
): boolean {
  if (!projectIndex.groupingSettings) {
    return isCheckoutScopedProjectSetup(setup, projectIndex)
  }
  return (getSetupsByRepoId(projectIndex).get(repoId) ?? [setup]).some((candidate) =>
    isCheckoutScopedProjectSetup(candidate, projectIndex)
  )
}

export type ProjectHeaderRevealTarget<R extends Pick<ProjectSectionRepo, 'displayName'> = Repo> = {
  key: string
  label: string
  repo?: R
  projectId?: string
}

const NULL_PROJECT_GROUPING_INDEX_KEY: object = {}
const projectGroupingForRepoCache = new WeakMap<
  ReadonlyMap<string, unknown>,
  WeakMap<object, Map<string, ProjectHeaderRevealTarget<Pick<ProjectSectionRepo, 'displayName'>>>>
>()

export function getProjectGroupingForRepo<R extends Pick<ProjectSectionRepo, 'displayName'>>(
  repoId: string,
  repoMap: ReadonlyMap<string, R>,
  projectIndex: ProjectGroupingIndex | null
): ProjectHeaderRevealTarget<R> {
  const repo = repoMap.get(repoId)
  const indexKey: object = projectIndex ?? NULL_PROJECT_GROUPING_INDEX_KEY
  let byIndex = projectGroupingForRepoCache.get(repoMap)
  let byRepoId = byIndex?.get(indexKey)
  const cached = byRepoId?.get(repoId)
  if (cached && cached.repo === repo) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cached under this exact repoMap whose values are R, and cached.repo === repo.
    return cached as ProjectHeaderRevealTarget<R>
  }
  const setup = projectIndex?.setupByRepoId.get(repoId)
  const project = setup ? projectIndex?.projectById.get(setup.projectId) : undefined
  let result: ProjectHeaderRevealTarget<R>
  if (!setup || !project) {
    result = {
      key: `repo:${repoId}`,
      label: repo?.displayName ?? 'Unknown',
      repo
    }
  } else if (projectIndex && isCheckoutScopedRepo(repoId, setup, projectIndex)) {
    result = {
      key: `project:${project.id}::setup:${repoId}`,
      label: repo?.displayName ?? setup.displayName,
      repo,
      projectId: project.id
    }
  } else {
    result = {
      key: `project:${project.id}`,
      label: project.displayName,
      repo,
      projectId: project.id
    }
  }
  if (!byIndex) {
    byIndex = new WeakMap()
    projectGroupingForRepoCache.set(repoMap, byIndex)
  }
  if (!byRepoId) {
    byRepoId = new Map()
    byIndex.set(indexKey, byRepoId)
  }
  byRepoId.set(repoId, result)
  return result
}

export function getProjectHeaderRevealTarget(
  repoId: string,
  repoMap: Map<string, Repo>,
  projectGrouping?: ProjectGroupingModel
): ProjectHeaderRevealTarget {
  return getProjectGroupingForRepo(repoId, repoMap, buildProjectGroupingIndex(projectGrouping))
}
