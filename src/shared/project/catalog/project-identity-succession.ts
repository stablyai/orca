import type { PersistedState } from '../../orca-profiles/persisted-state-types'
import type { Project } from '../project-types'
import {
  getHostLocalProjectId,
  type ProjectHostSetupProjection
} from '../host-setup/project-host-setup-projection'
import { markImmutableBotSnapshot } from '../../bots/bot-lookup-index'

export type ProjectIdentitySuccession = {
  /** Projected projects with user-set state carried forward from their predecessor row. */
  projects: readonly Project[]
  /** Predecessor project id -> surviving project id, for rows whose identity key changed. */
  remappedProjectIds: ReadonlyMap<string, string>
}

/** Saved state bound by Project ID; worktree metadata and automations re-derive or skip it. */
export const PROJECT_ID_BINDING_DOMAINS = [
  'bots',
  'botsNewerAgents',
  'botOfferDrafts',
  'folderWorkspaces'
] as const satisfies readonly (keyof PersistedState)[]

export type ProjectIdBindingDomain = (typeof PROJECT_ID_BINDING_DOMAINS)[number]

export type ProjectIdBindings = Partial<Pick<PersistedState, ProjectIdBindingDomain>>

/** Repair stranded references only when a prior promotion identifies the checkout. */
export function followProjectIdentitySuccession(
  state: ProjectIdBindings,
  succession: ProjectIdentitySuccession,
  liveProjects: readonly Project[]
): ProjectIdBindings {
  const liveProjectIds = new Set(liveProjects.map((project) => project.id))
  const remappedProjectIds = new Map(succession.remappedProjectIds)
  for (const project of succession.projects) {
    if (project.promotedFromRepoId) {
      const localId = getHostLocalProjectId(project.promotedFromRepoId)
      if (!liveProjectIds.has(localId)) {
        remappedProjectIds.set(localId, project.id)
      }
    }
  }
  if (remappedProjectIds.size === 0) {
    return {}
  }
  const follow = <T extends { projectId?: string; projectSecretGrants?: string[] }>(row: T): T => {
    const projectId = row?.projectId && remappedProjectIds.get(row.projectId)
    if (!projectId) {
      return row
    }
    // A same-named secret at the destination may belong to a different owner or profile.
    return row.projectSecretGrants?.length
      ? { ...row, projectId, projectSecretGrants: [] }
      : { ...row, projectId }
  }
  const isRemapped = (row: { projectId?: string }): boolean =>
    row?.projectId !== undefined && remappedProjectIds.has(row.projectId)
  const followRows = <T extends { projectId?: string }>(rows: T[] | undefined): T[] | undefined =>
    rows?.some(isRemapped) ? rows.map(follow) : undefined
  // Why: getBots trusts a marked array as unchanged; an unmarked one is copied and compared per read.
  const bots = followRows(state.bots)
  const botsNewerAgents = followRows(state.botsNewerAgents)
  if (bots) {
    markImmutableBotSnapshot(bots)
  }
  if (botsNewerAgents) {
    markImmutableBotSnapshot(botsNewerAgents)
  }
  const folderWorkspaces = followRows(state.folderWorkspaces)
  const drafts = state.botOfferDrafts ? Object.entries(state.botOfferDrafts) : []
  const botOfferDrafts = drafts.some(([, draft]) => isRemapped(draft))
    ? Object.fromEntries(drafts.map(([id, draft]) => [id, follow(draft)]))
    : undefined
  return {
    ...(bots ? { bots } : {}),
    ...(botsNewerAgents ? { botsNewerAgents } : {}),
    ...(botOfferDrafts ? { botOfferDrafts } : {}),
    ...(folderWorkspaces ? { folderWorkspaces } : {})
  }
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
  const hasUserState =
    promotedFromRepoId !== undefined ||
    previous.localWindowsRuntimePreference !== undefined ||
    previous.shortCode !== undefined ||
    previous.isStandalone !== undefined ||
    previous.members !== undefined ||
    previous.config !== undefined ||
    previous.cloudTarget !== undefined ||
    previous.configUpdatedAt !== undefined
  if (!hasUserState) {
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
  const unmatched = projectedProjects.filter((project) => !previousById.has(project.id))
  const previousIndicesByRepo = new Map<string, number[]>()
  if (unmatched.length > 0) {
    orphanedPrevious.forEach((previous, index) => {
      for (const repoId of previous.sourceRepoIds) {
        if (ambiguous.has(repoId)) {
          continue
        }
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
  const remappedProjectIds = new Map<string, string>()
  const projects = projectedProjects.map((project) => {
    const exact = previousById.get(project.id)
    if (exact) {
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
    for (const repoId of project.sourceRepoIds) {
      const localId = getHostLocalProjectId(repoId)
      const local = previousById.get(localId)
      if (
        local &&
        !local.isStandalone &&
        local.sourceRepoIds.includes(repoId) &&
        !ambiguous.has(repoId) &&
        !projectedIds.has(localId)
      ) {
        remappedProjectIds.set(localId, project.id)
      }
    }
  }
  return { projects, remappedProjectIds }
}
