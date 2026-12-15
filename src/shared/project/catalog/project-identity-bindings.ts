import type { PersistedState } from '../../orca-profiles/persisted-state-types'
import type { Project } from '../project-types'
import type { ProjectIdentitySuccession } from './project-identity-succession'
import { getHostLocalProjectId } from '../host-setup/project-host-setup-projection'
import { markImmutableBotSnapshot } from '../../bots/bot-lookup-index'

/** Saved state bound by Project ID; worktree metadata and automations re-derive or skip it. */
export const PROJECT_ID_BINDING_DOMAINS = [
  'bots',
  'botsNewerAgents',
  'botOfferDrafts',
  'folderWorkspaces',
  'unresolvedProjectSettings'
] as const satisfies readonly (keyof PersistedState)[]

export type ProjectIdBindingDomain = (typeof PROJECT_ID_BINDING_DOMAINS)[number]

export type ProjectIdBindings = Partial<Pick<PersistedState, ProjectIdBindingDomain>>

type BoundRecord = { projectId?: string; projectSecretGrants?: string[] }

// Keep detached settings in a separate profile domain, never among routable Projects.
function preserveUnresolved(
  state: ProjectIdBindings,
  unresolved: readonly Project[]
): ProjectIdBindings {
  if (!unresolved.length) {
    return {}
  }
  const saved = Array.isArray(state.unresolvedProjectSettings)
    ? state.unresolvedProjectSettings
    : []
  const seen = new Set(saved.map((row) => JSON.stringify(row)))
  const additions = unresolved.filter((row) => !seen.has(JSON.stringify(row)))
  return additions.length ? { unresolvedProjectSettings: [...saved, ...additions] } : {}
}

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
  const recovery = preserveUnresolved(state, succession.unresolved)
  if (remappedProjectIds.size === 0 && succession.resetGrants.size === 0) {
    return recovery
  }
  const needsUpdate = (row: BoundRecord): boolean =>
    row?.projectId !== undefined &&
    (remappedProjectIds.has(row.projectId) ||
      (Boolean(row.projectSecretGrants?.length) && succession.resetGrants.has(row.projectId)))
  const follow = <T extends BoundRecord>(row: T): T => {
    if (!needsUpdate(row) || !row.projectId) {
      return row
    }
    const projectId = remappedProjectIds.get(row.projectId) ?? row.projectId
    // A same-named secret at the destination may belong to a different owner or profile.
    return row.projectSecretGrants?.length
      ? { ...row, projectId, projectSecretGrants: [] }
      : { ...row, projectId }
  }
  const followRows = <T extends BoundRecord>(rows: T[] | undefined): T[] | undefined =>
    Array.isArray(rows) && rows.some(needsUpdate) ? rows.map(follow) : undefined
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
  const botOfferDrafts = drafts.some(([, draft]) => needsUpdate(draft))
    ? Object.fromEntries(drafts.map(([id, draft]) => [id, follow(draft)]))
    : undefined
  return {
    ...recovery,
    ...(bots ? { bots } : {}),
    ...(botsNewerAgents ? { botsNewerAgents } : {}),
    ...(botOfferDrafts ? { botOfferDrafts } : {}),
    ...(folderWorkspaces ? { folderWorkspaces } : {})
  }
}
