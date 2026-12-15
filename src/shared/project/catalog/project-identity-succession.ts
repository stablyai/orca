import type { PersistedState } from '../../orca-profiles/persisted-state-types'
import type { Project } from '../project-types'
import { getHostLocalProjectId } from '../host-setup/project-host-setup-projection'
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

/** `repo:<id>` IDs a projected Project now owns, when no live Project still uses that ID. */
function strandedHostLocalProjectIds(
  projectedProjects: readonly Project[],
  liveProjectIds: ReadonlySet<string>
): Map<string, string> {
  const stranded = new Map<string, string>()
  for (const project of projectedProjects) {
    for (const repoId of project.sourceRepoIds) {
      const hostLocalId = getHostLocalProjectId(repoId)
      if (!liveProjectIds.has(hostLocalId) && !stranded.has(hostLocalId)) {
        stranded.set(hostLocalId, project.id)
      }
    }
  }
  return stranded
}

/** Rewrites bindings to renamed Projects, including ones older builds left on a gone `repo:<id>`. */
export function followProjectIdentitySuccession(
  state: ProjectIdBindings,
  succession: ProjectIdentitySuccession,
  liveProjects: readonly Project[]
): ProjectIdBindings {
  const liveProjectIds = new Set(liveProjects.map((project) => project.id))
  const remappedProjectIds = new Map([
    ...strandedHostLocalProjectIds(succession.projects, liveProjectIds),
    ...succession.remappedProjectIds
  ])
  if (remappedProjectIds.size === 0) {
    return {}
  }
  const promoted = new Set(
    succession.projects.flatMap((project) =>
      project.promotedFromRepoId ? [getHostLocalProjectId(project.promotedFromRepoId)] : []
    )
  )
  const follow = <T extends { projectId?: string; projectSecretGrants?: string[] }>(row: T): T => {
    const projectId = row.projectId && remappedProjectIds.get(row.projectId)
    if (!row.projectId || !projectId) {
      return row
    }
    // Never carry a name-based grant across a remote change or a merge into another Project.
    return row.projectSecretGrants?.length && !promoted.has(row.projectId)
      ? { ...row, projectId, projectSecretGrants: [] }
      : { ...row, projectId }
  }
  const isRemapped = (row: { projectId?: string }): boolean =>
    row.projectId !== undefined && remappedProjectIds.has(row.projectId)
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

function carryUserState(projected: Project, previous: Project): Project {
  // Only a direct, unambiguous promotion can carry the original checkout's local secret scope.
  const repoId = projected.sourceRepoIds[0]
  const promotedFromRepoId =
    repoId &&
    projected.sourceRepoIds.length === 1 &&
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

/** Carry user state/references through repo→git→github identity promotion and re-probes, preserving preferences without ghost rows.
 * Choose predecessors by shared source repos, newest updatedAt, then lowest prior/new IDs. Claim each prior once:
 * never merge distinct preferences; unmatched rows retain their own identity. */
export function carryProjectStateThroughIdentityChange(
  projectedProjects: readonly Project[],
  previousProjects: readonly Project[]
): ProjectIdentitySuccession {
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
      return carryUserState(project, exact)
    }
    const predecessor = predecessorByProjectId.get(project.id)
    if (!predecessor) {
      return project
    }
    remappedProjectIds.set(predecessor.id, project.id)
    return carryUserState(project, predecessor)
  })
  return { projects, remappedProjectIds }
}
