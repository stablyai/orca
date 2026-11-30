import type { Project, ProjectHostSetup, ProjectUpdateArgs } from '../project-types'
import type { Repo } from '../../repository/repo-types'
import { normalizeLinkedWorkItemPromptTemplate } from '../../linked-work-item-prompt-settings'
import { getProjectPromptTemplateOwner } from '../../project-prompt-template-owner'
import {
  mergeCatalogCreatedAt,
  mergeCatalogUpdatedAt,
  projectHostSetupProjectionFromRepos
} from '../host-setup/project-host-setup-projection'
import type { ProjectHostSetupProjection } from '../host-setup/project-host-setup-projection'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../execution-host/execution-host'

/** A catalog's project rows and the host setups that place them. */
export type ProjectCatalogRows = {
  projects: readonly Project[]
  projectHostSetups: readonly ProjectHostSetup[]
}

export function projectCompatibilityFromRepos(repos: readonly Repo[]): ProjectCatalogRows {
  const projection = projectHostSetupProjectionFromRepos(repos)
  return {
    projects: projection.projects,
    projectHostSetups: projection.setups
  }
}

export function mergeProjectCompatibilityProject(base: Project, overlay: Project): Project {
  const localWindowsRuntimePreference =
    'localWindowsRuntimePreference' in overlay
      ? overlay.localWindowsRuntimePreference
      : base.localWindowsRuntimePreference
  const project: Project = {
    ...base,
    ...overlay,
    // Why: all-host startup fetches hosts separately; one host's record must not erase repo ownership learned from another host with the same id.
    sourceRepoIds: [...new Set([...base.sourceRepoIds, ...overlay.sourceRepoIds])],
    // Zero means unknown, not epoch; plain min/max would let missing timestamps beat real evidence.
    createdAt: mergeCatalogCreatedAt(base.createdAt, overlay.createdAt),
    updatedAt: mergeCatalogUpdatedAt(base.updatedAt, overlay.updatedAt)
  }
  if (localWindowsRuntimePreference === undefined) {
    delete project.localWindowsRuntimePreference
  } else {
    project.localWindowsRuntimePreference = localWindowsRuntimePreference
  }
  return project
}

export function mergeProjectCompatibilityProjects(
  base: readonly Project[],
  overlay: readonly Project[]
): Project[] {
  const merged = [...base]
  const indexById = new Map(merged.map((entry, index) => [entry.id, index]))
  for (const entry of overlay) {
    const index = indexById.get(entry.id)
    if (index === undefined) {
      indexById.set(entry.id, merged.length)
      merged.push(entry)
    } else {
      merged[index] = mergeProjectCompatibilityProject(merged[index]!, entry)
    }
  }
  return merged
}

export function mergeUpdatedProjectCompatibilityProject(
  base: Project,
  updated: Project,
  updates: ProjectUpdateArgs['updates'],
  reposById: ReadonlyMap<string, readonly Repo[]>
): Project {
  const project = mergeProjectCompatibilityProject(base, updated)
  project.displayName = getLocalHostRepoDisplayName(project, reposById) ?? base.displayName
  if ('localWindowsRuntimePreference' in updates) {
    const localWindowsRuntimePreference =
      'localWindowsRuntimePreference' in updated
        ? updated.localWindowsRuntimePreference
        : updates.localWindowsRuntimePreference
    // Why: project.update returns one host's record, but preference clears must override the cross-host metadata-preservation merge.
    if (localWindowsRuntimePreference === undefined) {
      delete project.localWindowsRuntimePreference
    } else {
      project.localWindowsRuntimePreference = localWindowsRuntimePreference
    }
  }
  if ('linkedWorkItemPromptTemplate' in updates) {
    const template = normalizeLinkedWorkItemPromptTemplate(updated.linkedWorkItemPromptTemplate)
    if (template === undefined) {
      delete project.linkedWorkItemPromptTemplate
    } else {
      project.linkedWorkItemPromptTemplate = template
    }
  }
  return project
}

export function getCurrentSourceRepoIds(
  project: Project,
  currentRepoIds: ReadonlySet<string>
): string[] {
  return project.sourceRepoIds.filter((repoId) => currentRepoIds.has(repoId))
}

export function getReposById(repos: readonly Repo[]): Map<string, Repo[]> {
  const reposById = new Map<string, Repo[]>()
  for (const repo of repos) {
    const existing = reposById.get(repo.id)
    if (existing) {
      existing.push(repo)
    } else {
      reposById.set(repo.id, [repo])
    }
  }
  return reposById
}

export function getSourceRepoIdsOutsideHost(
  project: Project,
  reposById: ReadonlyMap<string, readonly Repo[]>,
  hostId: string
): string[] {
  return project.sourceRepoIds.filter((repoId) => {
    const repos = reposById.get(repoId) ?? []
    return repos.some((repo) => getRepoExecutionHostId(repo) !== hostId)
  })
}

export function getMergedSourceRepoIdsForHostRefresh(
  previous: Project,
  current: Project,
  reposById: ReadonlyMap<string, readonly Repo[]>,
  hostId: string
): string[] {
  // Current-first ownership order stays stable across host refreshes; prefixing other hosts prevented row identity reuse.
  return [
    ...new Set([
      ...getCurrentSourceRepoIds(current, new Set(reposById.keys())),
      ...getSourceRepoIdsOutsideHost(previous, reposById, hostId)
    ])
  ]
}

export function projectWithCurrentSourceRepoIds(
  project: Project,
  currentRepoIds: ReadonlySet<string>
): Project {
  const sourceRepoIds = getCurrentSourceRepoIds(project, currentRepoIds)
  return sourceRepoIds.length === project.sourceRepoIds.length
    ? project
    : { ...project, sourceRepoIds }
}

function getHostRepo(
  project: Project,
  reposById: ReadonlyMap<string, readonly Repo[]>,
  hostId: string
): Repo | null {
  for (const repoId of project.sourceRepoIds) {
    for (const repo of reposById.get(repoId) ?? []) {
      if (getRepoExecutionHostId(repo) === hostId) {
        return repo
      }
    }
  }
  return null
}

function getLocalHostRepo(
  project: Project,
  reposById: ReadonlyMap<string, readonly Repo[]>
): Repo | null {
  return getHostRepo(project, reposById, LOCAL_EXECUTION_HOST_ID)
}

export function getLocalHostRepoBadgeColor(
  project: Project,
  reposById: ReadonlyMap<string, readonly Repo[]>
): string | null {
  return getLocalHostRepo(project, reposById)?.badgeColor ?? null
}

// Why: the project name is per-machine repo metadata, like badge color; another host's checkout name must not replace it.
export function getLocalHostRepoDisplayName(
  project: Project,
  reposById: ReadonlyMap<string, readonly Repo[]>
): string | null {
  return getLocalHostRepo(project, reposById)?.displayName ?? null
}

export function projectWithLocalHostRepoDisplayName(
  project: Project,
  reposById: ReadonlyMap<string, readonly Repo[]>
): Project {
  const displayName = getLocalHostRepoDisplayName(project, reposById)
  return displayName === null || displayName === project.displayName
    ? project
    : { ...project, displayName }
}

// Why: a host's setup response carries only that host's name and repos; keep the local checkout's name and other hosts' ownership.
export function upsertProjectKeepingLocalName(
  projects: readonly Project[],
  project: Project,
  repos: readonly Repo[]
): Project[] {
  const existing = projects.find((entry) => entry.id === project.id)
  const sourceRepoIds = [...new Set([...(existing?.sourceRepoIds ?? []), ...project.sourceRepoIds])]
  const next = projectWithLocalHostRepoDisplayName(
    { ...project, sourceRepoIds },
    getReposById(repos)
  )
  return existing
    ? projects.map((entry) => (entry.id === project.id ? next : entry))
    : [...projects, next]
}

export function mergePreviousProjectMetadata(
  previous: Project,
  current: Project,
  reposById: ReadonlyMap<string, readonly Repo[]>,
  hostId: string,
  setups: readonly ProjectHostSetup[] = []
): Project {
  const project = mergeProjectCompatibilityProject(previous, current)
  const sourceRepoIds = getMergedSourceRepoIdsForHostRefresh(previous, current, reposById, hostId)
  const mergedSources = { ...project, sourceRepoIds }
  const localRepo = getLocalHostRepo(mergedSources, reposById)
  // Why: name and color are per-host repo metadata; the local checkout wins, else the refreshing host's repo carries its renames.
  project.displayName =
    (localRepo ?? getHostRepo(mergedSources, reposById, hostId))?.displayName ??
    previous.displayName
  if (localRepo) {
    project.badgeColor = localRepo.badgeColor
  }
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    // Why: localWindowsRuntimePreference belongs to the local host; a local refresh that omits it is authoritative and clears stale renderer state.
    if ('localWindowsRuntimePreference' in current) {
      if (current.localWindowsRuntimePreference === undefined) {
        delete project.localWindowsRuntimePreference
      } else {
        project.localWindowsRuntimePreference = current.localWindowsRuntimePreference
      }
    } else {
      delete project.localWindowsRuntimePreference
    }
  } else if (previous.localWindowsRuntimePreference !== undefined) {
    // Why: a remote runtime's local Windows preference must not overwrite the client-local project runtime setting.
    project.localWindowsRuntimePreference = previous.localWindowsRuntimePreference
  }
  const templateOwner = getProjectPromptTemplateOwner(
    {
      id: project.id,
      sourceRepoIds: [...new Set([...previous.sourceRepoIds, ...current.sourceRepoIds])]
    },
    setups,
    [...reposById.values()].flat()
  )
  if (hostId === templateOwner) {
    const template = normalizeLinkedWorkItemPromptTemplate(current.linkedWorkItemPromptTemplate)
    if (template === undefined) {
      delete project.linkedWorkItemPromptTemplate
    } else {
      project.linkedWorkItemPromptTemplate = template
    }
  } else if (previous.linkedWorkItemPromptTemplate !== undefined) {
    project.linkedWorkItemPromptTemplate = previous.linkedWorkItemPromptTemplate
  } else {
    delete project.linkedWorkItemPromptTemplate
  }
  return {
    ...project,
    // Why: fetched project metadata can lag repo.list; track ownership to the reconciled repos so removed-host repos don't linger.
    sourceRepoIds
  }
}

export function mergeProjectHostSetupCompatibility(
  derived: ProjectCatalogRows,
  fetched: ProjectHostSetupProjection
): ProjectCatalogRows {
  const fetchedRepoSetupKeys = new Set(fetched.setups.map(getRepoDerivedSetupKey))
  const derivedSetups = derived.projectHostSetups.filter(
    (setup) => !fetchedRepoSetupKeys.has(getRepoDerivedSetupKey(setup))
  )
  const projectHostSetups = mergeProjectHostSetupsByOwner(derivedSetups, fetched.setups)
  const setupProjectIds = new Set(projectHostSetups.map((setup) => setup.projectId))
  const fetchedProjectIds = new Set(fetched.projects.map((project) => project.id))
  return {
    projects: mergeProjectCompatibilityProjects(derived.projects, fetched.projects).filter(
      (project) => fetchedProjectIds.has(project.id) || setupProjectIds.has(project.id)
    ),
    projectHostSetups
  }
}

export function getRepoDerivedSetupKey(setup: ProjectHostSetup): string {
  // Why: authoritative routing provenance may be absent from the repo-derived fallback it replaces.
  return JSON.stringify([setup.hostId, setup.repoId || setup.id])
}

export function getProjectHostSetupOwnerKey(setup: ProjectHostSetup): string {
  return JSON.stringify([
    setup.hostId,
    setup.executionHostId ?? setup.hostId,
    setup.runtimeOwnerEnvironmentId ?? null,
    setup.repoId || setup.id
  ])
}

export function mergeProjectHostSetupsByOwner(
  base: readonly ProjectHostSetup[],
  overlay: readonly ProjectHostSetup[]
): ProjectHostSetup[] {
  const merged = [...base]
  const indexByOwner = new Map(
    merged.map((entry, index) => [getProjectHostSetupOwnerKey(entry), index])
  )
  for (const entry of overlay) {
    const index = indexByOwner.get(getProjectHostSetupOwnerKey(entry))
    if (index === undefined) {
      indexByOwner.set(getProjectHostSetupOwnerKey(entry), merged.length)
      merged.push(entry)
    } else {
      merged[index] = entry
    }
  }
  return merged
}
