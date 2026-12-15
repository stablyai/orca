import type { PersistedState } from '../../orca-profiles/persisted-state-types'
import type { Project } from '../project-types'
import {
  getHostLocalProjectId,
  type ProjectHostSetupProjection
} from '../host-setup/project-host-setup-projection'

export type ProjectIdentitySuccession = {
  /** Projected projects with user-set state carried forward from their predecessor row. */
  projects: readonly Project[]
  /** Predecessor project id -> surviving project id, for rows whose identity key changed. */
  remappedProjectIds: ReadonlyMap<string, string>
  resetGrants: ReadonlySet<string>
  unresolved: readonly Project[]
}

function hasUserState(previous: Project): boolean {
  return (
    previous.localWindowsRuntimePreference !== undefined ||
    previous.shortCode !== undefined ||
    previous.isStandalone !== undefined ||
    previous.members !== undefined ||
    previous.config !== undefined ||
    previous.cloudTarget !== undefined ||
    previous.configUpdatedAt !== undefined
  )
}

function carryUserState(
  projected: Project,
  previous: Project,
  ambiguous: ReadonlySet<string>
): Project {
  // Only a direct, unambiguous promotion can carry the original checkout's local secret scope.
  const repoId = projected.sourceRepoIds[0]
  const promotedFromRepoId =
    repoId &&
    projected.sourceRepoIds.length === 1 &&
    !ambiguous.has(repoId) &&
    previous.isStandalone !== true &&
    (previous.id === projected.id
      ? previous.promotedFromRepoId === repoId
      : previous.id === getHostLocalProjectId(repoId))
      ? repoId
      : undefined
  if (!promotedFromRepoId && !hasUserState(previous)) {
    return projected
  }
  return {
    ...projected,
    ...(promotedFromRepoId ? { promotedFromRepoId } : {}),
    ...(previous.localWindowsRuntimePreference !== undefined
      ? { localWindowsRuntimePreference: previous.localWindowsRuntimePreference }
      : {}),
    ...(previous.shortCode !== undefined ? { shortCode: previous.shortCode } : {}),
    ...(previous.isStandalone !== undefined ? { isStandalone: previous.isStandalone } : {}),
    ...(previous.members !== undefined ? { members: previous.members } : {}),
    ...(previous.config !== undefined ? { config: previous.config } : {}),
    ...(previous.cloudTarget !== undefined ? { cloudTarget: previous.cloudTarget } : {}),
    ...(previous.configUpdatedAt !== undefined
      ? { configUpdatedAt: previous.configUpdatedAt }
      : {}),
    updatedAt: Math.max(projected.updatedAt, previous.updatedAt)
  }
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

// Projection deduplicates sourceRepoIds, so check the original setup rows for host collisions.
function ambiguousCheckoutIds(
  projection: ProjectHostSetupProjection,
  previous: Pick<PersistedState, 'projects' | 'projectHostSetups'>
): Set<string> {
  const ambiguous = new Set<string>()
  const hosts = new Map<string, string>()
  for (const setup of projection.setups) {
    if (hosts.has(setup.repoId)) {
      ambiguous.add(setup.repoId)
    }
    hosts.set(setup.repoId, setup.hostId)
  }
  for (const setup of previous.projectHostSetups ?? []) {
    if (hosts.has(setup.repoId) && hosts.get(setup.repoId) !== setup.hostId) {
      ambiguous.add(setup.repoId)
    }
  }
  const seen = new Set<string>()
  for (const project of previous.projects ?? []) {
    if (project.isStandalone) {
      continue
    }
    for (const id of project.sourceRepoIds) {
      if (seen.has(id)) {
        ambiguous.add(id)
      }
      seen.add(id)
    }
  }
  return ambiguous
}

/** Carry user state/references through repo→git→github identity promotion and re-probes, preserving preferences without ghost rows.
 * Choose predecessors by shared source repos, newest updatedAt, then lowest prior/new IDs. Claim each prior once:
 * never merge distinct preferences; unmatched rows retain their own identity. */
export function carryProjectStateThroughIdentityChange(
  projection: ProjectHostSetupProjection,
  previous: Pick<PersistedState, 'projects' | 'projectHostSetups'>
): ProjectIdentitySuccession {
  const projectedProjects = projection.projects
  const previousProjects = previous.projects ?? []
  const ambiguous = ambiguousCheckoutIds(projection, previous)
  const previousById = new Map(previousProjects.map((project) => [project.id, project]))
  const projectedIds = new Set(projectedProjects.map((project) => project.id))
  // Why: a row still projected under its own id, or a standalone row, is live, not a predecessor.
  const orphanedPrevious = previousProjects.filter(
    (project) => !projectedIds.has(project.id) && project.isStandalone !== true
  )
  const ambiguousProject = (project: Project): boolean =>
    project.sourceRepoIds.some((id) => ambiguous.has(id))
  const unmatched = projectedProjects.filter(
    (project) => !previousById.has(project.id) && !ambiguousProject(project)
  )
  const previousIndicesByRepo = new Map<string, number[]>()
  if (unmatched.length > 0) {
    orphanedPrevious.forEach((previous, index) => {
      if (ambiguousProject(previous)) {
        return
      }
      for (const repoId of previous.sourceRepoIds) {
        const indices = previousIndicesByRepo.get(repoId)
        if (indices) {
          indices.push(index)
        } else {
          previousIndicesByRepo.set(repoId, [index])
        }
      }
    })
  }
  const candidates = unmatched.flatMap((project) => {
    const overlaps = new Map<number, number>()
    for (const repoId of new Set(project.sourceRepoIds)) {
      for (const index of previousIndicesByRepo.get(repoId) ?? []) {
        overlaps.set(index, (overlaps.get(index) ?? 0) + 1)
      }
    }
    // Preserve input order when the candidate comparator ties on legacy duplicate IDs.
    return [...overlaps]
      .sort(([left], [right]) => left - right)
      .map(([index, shared]) => ({
        project,
        previous: orphanedPrevious[index],
        shared
      }))
  })
  candidates.sort(
    (left, right) =>
      right.shared - left.shared ||
      right.previous.updatedAt - left.previous.updatedAt ||
      compareStrings(left.previous.id, right.previous.id) ||
      compareStrings(left.project.id, right.project.id)
  )
  const claimedPreviousIds = new Set<string>()
  const predecessorByProjectId = new Map<string, Project>()
  for (const candidate of candidates) {
    if (
      claimedPreviousIds.has(candidate.previous.id) ||
      predecessorByProjectId.has(candidate.project.id)
    ) {
      continue
    }
    claimedPreviousIds.add(candidate.previous.id)
    predecessorByProjectId.set(candidate.project.id, candidate.previous)
  }
  const resetGrants = new Set<string>()
  const survivingRepos = new Set(projection.setups.map((setup) => setup.repoId))
  const unresolved = orphanedPrevious.filter(
    (project) =>
      !claimedPreviousIds.has(project.id) &&
      hasUserState(project) &&
      project.sourceRepoIds.some((id) => survivingRepos.has(id))
  )
  const remappedProjectIds = new Map<string, string>()
  const projects = projectedProjects.map((project) => {
    const exact = previousById.get(project.id)
    if (!exact) {
      // A reused ID can still have a bot pointing at the old, removed Project.
      resetGrants.add(project.id)
    } else {
      const oldIds = new Set(exact.sourceRepoIds)
      if (ambiguousProject(project) || ambiguousProject(exact)) {
        resetGrants.add(project.id)
        if (hasUserState(exact)) {
          unresolved.push(exact)
        }
        return project
      }
      if (
        oldIds.size !== project.sourceRepoIds.length ||
        project.sourceRepoIds.some((id) => !oldIds.has(id))
      ) {
        resetGrants.add(project.id)
      }
      return carryUserState(project, exact, ambiguous)
    }
    const predecessor = predecessorByProjectId.get(project.id)
    if (!predecessor) {
      return project
    }
    remappedProjectIds.set(predecessor.id, project.id)
    return carryUserState(project, predecessor, ambiguous)
  })
  // A checkout can join an existing remote Project without becoming its config predecessor.
  for (const project of projects) {
    if (ambiguousProject(project)) {
      continue
    }
    for (const repoId of project.sourceRepoIds) {
      const localId = getHostLocalProjectId(repoId)
      const local = previousById.get(localId)
      if (
        local &&
        !local.isStandalone &&
        local.sourceRepoIds.includes(repoId) &&
        !ambiguousProject(local) &&
        !projectedIds.has(localId)
      ) {
        remappedProjectIds.set(localId, project.id)
      }
    }
  }
  return { projects, remappedProjectIds, resetGrants, unresolved }
}
