import type { Project } from '../project-types'
import type { Automation } from '../../automations/automation-definition'
import type { Bot } from '../../bot-types'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import type { WorktreeMeta } from '../../worktree/meta-types'

export type ProjectIdentitySuccession = {
  /** Projected projects with user-set state carried forward from their predecessor row. */
  projects: readonly Project[]
  /** Predecessor project id -> surviving project id, for rows whose identity key changed. */
  remappedProjectIds: ReadonlyMap<string, string>
}

export type ProjectIdentityReferenceState = {
  bots?: Bot[]
  botsNewerAgents?: Bot[]
  botOfferDrafts?: Record<string, Bot>
  automations?: Automation[]
  folderWorkspaces?: FolderWorkspace[]
  worktreeMeta?: Record<string, WorktreeMeta>
}

export type ProjectIdentityReferenceUpdates = Partial<ProjectIdentityReferenceState>

function remapProjectId<T extends { projectId?: string }>(
  row: T,
  remappedProjectIds: ReadonlyMap<string, string>
): T {
  const projectId = row.projectId ? remappedProjectIds.get(row.projectId) : undefined
  return projectId ? { ...row, projectId } : row
}

function remapRows<T extends { projectId?: string }>(
  rows: T[] | undefined,
  remappedProjectIds: ReadonlyMap<string, string>
): T[] | undefined {
  if (!rows) {
    return undefined
  }
  let changed = false
  const remapped = rows.map((row) => {
    const next = remapProjectId(row, remappedProjectIds)
    changed ||= next !== row
    return next
  })
  return changed ? remapped : rows
}

/** Move persisted fields whose projectId names the current Orca Project identity. */
export function remapProjectIdentityReferences(
  state: ProjectIdentityReferenceState,
  remappedProjectIds: ReadonlyMap<string, string>
): ProjectIdentityReferenceUpdates {
  if (remappedProjectIds.size === 0) {
    return {}
  }
  const updates: ProjectIdentityReferenceUpdates = {}
  const bots = remapRows(state.bots, remappedProjectIds)
  if (bots !== state.bots) {
    updates.bots = bots
  }
  const botsNewerAgents = remapRows(state.botsNewerAgents, remappedProjectIds)
  if (botsNewerAgents !== state.botsNewerAgents) {
    updates.botsNewerAgents = botsNewerAgents
  }
  const folderWorkspaces = remapRows(state.folderWorkspaces, remappedProjectIds)
  if (folderWorkspaces !== state.folderWorkspaces) {
    updates.folderWorkspaces = folderWorkspaces
  }

  if (state.botOfferDrafts) {
    let changed = false
    const botOfferDrafts = Object.fromEntries(
      Object.entries(state.botOfferDrafts).map(([id, bot]) => {
        const next = remapProjectId(bot, remappedProjectIds)
        changed ||= next !== bot
        return [id, next]
      })
    )
    if (changed) {
      updates.botOfferDrafts = botOfferDrafts
    }
  }

  if (state.automations) {
    let changed = false
    const automations = state.automations.map((automation) => {
      const runContext = automation.runContext
      const projectId = runContext ? remappedProjectIds.get(runContext.projectId) : undefined
      if (!projectId || !runContext) {
        return automation
      }
      changed = true
      return { ...automation, runContext: { ...runContext, projectId } }
    })
    if (changed) {
      updates.automations = automations
    }
  }

  if (state.worktreeMeta) {
    let changed = false
    const worktreeMeta = Object.fromEntries(
      Object.entries(state.worktreeMeta).map(([id, meta]) => {
        const next = remapProjectId(meta, remappedProjectIds)
        const provenance = meta.automationProvenance
        const provenanceProjectId = provenance?.projectId
        const remappedProvenanceProjectId = provenanceProjectId
          ? remappedProjectIds.get(provenanceProjectId)
          : undefined
        const withProvenance =
          remappedProvenanceProjectId && provenance
            ? {
                ...next,
                automationProvenance: {
                  ...provenance,
                  projectId: remappedProvenanceProjectId
                }
              }
            : next
        changed ||= withProvenance !== meta
        return [id, withProvenance]
      })
    )
    if (changed) {
      updates.worktreeMeta = worktreeMeta
    }
  }
  return updates
}

function carryUserState(projected: Project, previous: Project): Project {
  const hasUserState =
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
  // Why: a prior row that still exists under its own id is live, not a predecessor.
  const orphanedPrevious = previousProjects.filter((project) => !projectedIds.has(project.id))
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
