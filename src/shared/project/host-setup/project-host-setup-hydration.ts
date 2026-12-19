import type { Project, ProjectHostSetup } from '../project-types'
import type { Repo } from '../../repository/repo-types'
import {
  isProjectIdentityEndpointAlias,
  projectHostSetupProjectionFromRepos,
  type ProjectHostSetupProjection
} from './project-host-setup-projection'

/** Normalize hydrated IDs onto repos and fill missing setups with repo-derived rows. */
export function resolveProjectHostSetupProjection(
  repos: readonly Repo[],
  projects: readonly Project[],
  setups: readonly ProjectHostSetup[],
  derived: ProjectHostSetupProjection = projectHostSetupProjectionFromRepos(repos)
): ProjectHostSetupProjection {
  const aliasesByCanonicalId = new Map<string, Set<string>>()
  for (const setup of setups) {
    const index = derived.setups.findIndex(
      (row) => row.repoId === setup.repoId && row.hostId === setup.hostId
    )
    const repo = repos[index]
    if (index === -1 || !repo || !isProjectIdentityEndpointAlias(setup.projectId, repo)) {
      continue
    }
    const canonicalId = repo.gitRemoteIdentity?.canonicalKey ?? derived.setups[index].projectId
    const aliases = aliasesByCanonicalId.get(canonicalId) ?? new Set<string>()
    aliases.add(setup.projectId)
    aliasesByCanonicalId.set(canonicalId, aliases)
  }
  const uniqueAliasByCanonicalId = new Map(
    [...aliasesByCanonicalId].flatMap(([canonicalId, aliases]) =>
      aliases.size === 1 ? [[canonicalId, [...aliases][0]!] as const] : []
    )
  )
  if (uniqueAliasByCanonicalId.size) {
    derived = {
      projects: derived.projects,
      setups: derived.setups.map((setup, index) => {
        const repo = repos[index]
        const canonicalId = repo?.gitRemoteIdentity?.canonicalKey ?? setup.projectId
        const alias = uniqueAliasByCanonicalId.get(canonicalId)
        return alias && repo && isProjectIdentityEndpointAlias(alias, repo)
          ? { ...setup, projectId: alias }
          : setup
      })
    }
  }
  // Most catalogs already follow registration order. Avoid building indexes on that path.
  if (
    setups.length === derived.setups.length &&
    setups.every((setup, index) => {
      const row = derived.setups[index]
      return (
        setup.repoId === row.repoId &&
        setup.hostId === row.hostId &&
        setup.projectId === row.projectId
      )
    })
  ) {
    return { projects, setups }
  }
  // Projection emits one setup per registration in repo order.
  const byHost = new Map<string, Map<string, number>>()
  for (let i = 0; i < derived.setups.length; i++) {
    const row = derived.setups[i]
    let registrations = byHost.get(row.hostId)
    if (!registrations) {
      registrations = new Map()
      byHost.set(row.hostId, registrations)
    }
    registrations.set(row.repoId, i)
  }
  const covered = new Uint8Array(derived.setups.length)
  const replaced = new Set<string>()
  let repaired: ProjectHostSetup[] | undefined
  for (let index = 0; index < setups.length; index++) {
    const setup = setups[index]
    const registrations = byHost.get(setup.hostId)
    const owner = registrations?.get(setup.repoId) ?? registrations?.get(setup.id)
    if (owner === undefined) {
      continue
    }
    covered[owner] = 1
    const { projectId, repoId } = derived.setups[owner]
    // A bare fallback carries less evidence than an authoritative runtime identity.
    if (
      projectId === setup.projectId ||
      (repos[owner] && isProjectIdentityEndpointAlias(setup.projectId, repos[owner])) ||
      (projectId === `repo:${repoId}` && !repos[owner]?.linkedFolderProjectId)
    ) {
      continue
    }
    replaced.add(setup.projectId)
    repaired ??= [...setups]
    repaired[index] = { ...setup, projectId }
  }
  if (!repaired && !covered.includes(0)) {
    return { projects, setups }
  }

  const normalized = repaired ?? setups
  const sources = new Map<string, Set<string>>()
  for (const setup of normalized) {
    let ids = sources.get(setup.projectId)
    if (!ids) {
      ids = new Set()
      sources.set(setup.projectId, ids)
    }
    ids.add(setup.repoId)
  }
  const hydrated = new Map(projects.map((project) => [project.id, project]))
  const merged: Project[] = []
  for (const project of derived.projects) {
    const existing = hydrated.get(project.id)
    hydrated.delete(project.id)
    const row = existing ?? project
    const kept = sources.get(project.id)
    const ids = kept ? [...new Set([...project.sourceRepoIds, ...kept])] : project.sourceRepoIds
    const sameSources =
      row.sourceRepoIds.length === ids.length && ids.every((id, i) => id === row.sourceRepoIds[i])
    merged.push(sameSources ? row : { ...row, sourceRepoIds: ids })
  }
  for (const project of hydrated.values()) {
    if (!replaced.has(project.id) || sources.has(project.id) || project.isStandalone) {
      merged.push(project)
    }
  }
  // Preserve authoritative setup IDs and distinct member rows for the same registration.
  const missing = derived.setups.filter((_, index) => !covered[index])
  return { projects: merged, setups: missing.length ? [...normalized, ...missing] : normalized }
}
