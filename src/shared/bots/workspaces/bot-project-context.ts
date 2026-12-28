import type { Bot } from '../core/bot-record-schemas'
import { botProjectIds, normalizeBotProjectIds } from '../../bot-types'
import type {
  Project,
  ProjectAgentDefaults,
  ProjectMcpServerEntry,
  ProjectMember
} from '../../project/project-types'

export type ResolvedBotProjectContext = {
  /** 'standalone' when no bound Project exists (bot operates in its home folder as before). */
  mode: 'standalone' | 'project'
  /** The first bound Project, kept for callers that show one. */
  project: Project | null
  /** Every bound Project that still exists, in saved order. */
  projects: readonly Project[]
  members: readonly ProjectMember[]
  /** Effective repo IDs whose skills this bot loads (combines bound Projects' repos + explicit skillProjects). */
  effectiveSkillRepoIds: readonly string[]
  /** Explicit owner-granted secret names intersected with the bound Projects' declared secrets (empty on non-owner turns). */
  grantedSecretNames: readonly string[]
  mcpServers?: Record<string, ProjectMcpServerEntry>
  agentDefaults?: ProjectAgentDefaults
  instructionsPath?: string
}

function dedupeMembers(projects: readonly Project[]): ProjectMember[] {
  const seen = new Set<string>()
  const members: ProjectMember[] = []
  for (const project of projects) {
    for (const member of project.members ?? []) {
      if (seen.has(member.id)) {
        continue
      }
      seen.add(member.id)
      members.push(member)
    }
  }
  return members
}

export function resolveBotProjectContext(args: {
  bot: Pick<Bot, 'projectId' | 'projectIds' | 'projectSecretGrants' | 'skillProjects'>
  projects: readonly Project[]
  /** Required: non-owner turns (e.g. teammates in Slack/Linear) must explicitly pass false so secrets never leak. */
  isOwnerTurn: boolean
  /** Optional secret names declared in repo `orca.yaml` in addition to `project.config.secretDeclarations`. */
  extraDeclaredSecretNames?: readonly string[]
}): ResolvedBotProjectContext {
  const explicitSkillRepos = args.bot.skillProjects ?? []
  const bound = botProjectIds(args.bot)
    .map((projectId) => args.projects.find((entry) => entry.id === projectId))
    .filter((project): project is Project => project !== undefined)
  if (bound.length === 0) {
    return {
      mode: 'standalone',
      project: null,
      projects: [],
      members: [],
      effectiveSkillRepoIds: [...explicitSkillRepos],
      grantedSecretNames: []
    }
  }

  const skillRepoIds = new Set<string>()
  for (const project of bound) {
    for (const repoId of project.sourceRepoIds) {
      skillRepoIds.add(repoId)
    }
    for (const member of project.members ?? []) {
      const repoId = member.repoId?.trim()
      if (repoId) {
        skillRepoIds.add(repoId)
      }
    }
  }
  for (const repoId of explicitSkillRepos) {
    skillRepoIds.add(repoId)
  }

  const declaredSecretNames = new Set<string>(args.extraDeclaredSecretNames ?? [])
  for (const project of bound) {
    for (const decl of project.config?.secretDeclarations ?? []) {
      declaredSecretNames.add(decl.name)
    }
  }
  const grantedSecretNames = args.isOwnerTurn
    ? [
        ...new Set(
          (args.bot.projectSecretGrants ?? []).filter((name) => declaredSecretNames.has(name))
        )
      ]
    : []

  let mcpServers: Record<string, ProjectMcpServerEntry> | undefined
  let agentDefaults: ProjectAgentDefaults | undefined
  let instructionsPath: string | undefined
  for (const project of bound) {
    if (project.config?.mcpServers) {
      mcpServers = { ...mcpServers, ...project.config.mcpServers }
    }
    if (!agentDefaults && project.config?.agentDefaults) {
      agentDefaults = project.config.agentDefaults
    }
    if (!instructionsPath && project.config?.instructionsPath) {
      instructionsPath = project.config.instructionsPath
    }
  }

  return {
    mode: 'project',
    project: bound[0],
    projects: bound,
    members: dedupeMembers(bound),
    effectiveSkillRepoIds: [...skillRepoIds],
    grantedSecretNames,
    ...(mcpServers ? { mcpServers } : {}),
    ...(agentDefaults ? { agentDefaults } : {}),
    ...(instructionsPath ? { instructionsPath } : {})
  }
}

function sameProjectIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

export function normalizeBotProjectUpdate<
  T extends {
    projectId?: string | null
    projectIds?: string[] | null
    projectSecretGrants?: string[]
  }
>(existing: Pick<Bot, 'projectId' | 'projectIds'>, updates: T): T {
  if (updates.projectSecretGrants !== undefined) {
    return updates
  }
  const nextIds =
    updates.projectIds !== undefined
      ? normalizeBotProjectIds(updates.projectIds ?? [])
      : updates.projectId !== undefined
        ? normalizeBotProjectIds(updates.projectId ? [updates.projectId] : [])
        : null
  if (nextIds === null) {
    return updates
  }
  return sameProjectIds(botProjectIds(existing), nextIds)
    ? updates
    : { ...updates, projectSecretGrants: [] }
}
