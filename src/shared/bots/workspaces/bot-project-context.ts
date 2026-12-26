import type { Bot } from '../core/bot-record-schemas'
import type {
  Project,
  ProjectAgentDefaults,
  ProjectMcpServerEntry,
  ProjectMember
} from '../../project/project-types'

export type ResolvedBotProjectContext = {
  /** 'standalone' when no Project is bound (bot operates in its home folder as before). */
  mode: 'standalone' | 'project'
  project: Project | null
  members: readonly ProjectMember[]
  /** Effective repo IDs whose skills this bot loads (combines bound Project repos + explicit skillProjects). */
  effectiveSkillRepoIds: readonly string[]
  /** Explicit owner-granted secret names intersected with the Project's declared secrets (empty on non-owner turns). */
  grantedSecretNames: readonly string[]
  mcpServers?: Record<string, ProjectMcpServerEntry>
  agentDefaults?: ProjectAgentDefaults
  instructionsPath?: string
}

export function resolveBotProjectContext(args: {
  bot: Pick<Bot, 'projectId' | 'projectSecretGrants' | 'skillProjects'>
  projects: readonly Project[]
  /** Required: non-owner turns (e.g. teammates in Slack/Linear) must explicitly pass false so secrets never leak. */
  isOwnerTurn: boolean
  /** Optional secret names declared in repo `orca.yaml` in addition to `project.config.secretDeclarations`. */
  extraDeclaredSecretNames?: readonly string[]
}): ResolvedBotProjectContext {
  const explicitSkillRepos = args.bot.skillProjects ?? []
  const projectId = args.bot.projectId?.trim()
  if (!projectId) {
    return {
      mode: 'standalone',
      project: null,
      members: [],
      effectiveSkillRepoIds: [...explicitSkillRepos],
      grantedSecretNames: []
    }
  }

  const project = args.projects.find((entry) => entry.id === projectId) ?? null
  if (!project) {
    return {
      mode: 'standalone',
      project: null,
      members: [],
      effectiveSkillRepoIds: [...explicitSkillRepos],
      grantedSecretNames: []
    }
  }

  const memberRepoIds = (project.members ?? [])
    .map((member) => member.repoId?.trim())
    .filter((repoId): repoId is string => Boolean(repoId))
  const effectiveSkillRepoIds = [
    ...new Set([...project.sourceRepoIds, ...memberRepoIds, ...explicitSkillRepos])
  ]

  const declaredSecretNames = new Set([
    ...(project.config?.secretDeclarations ?? []).map((decl) => decl.name),
    ...(args.extraDeclaredSecretNames ?? [])
  ])
  const grantedSecretNames = args.isOwnerTurn
    ? [
        ...new Set(
          (args.bot.projectSecretGrants ?? []).filter((name) => declaredSecretNames.has(name))
        )
      ]
    : []

  return {
    mode: 'project',
    project,
    members: project.members ?? [],
    effectiveSkillRepoIds,
    grantedSecretNames,
    ...(project.config?.mcpServers ? { mcpServers: project.config.mcpServers } : {}),
    ...(project.config?.agentDefaults ? { agentDefaults: project.config.agentDefaults } : {}),
    ...(project.config?.instructionsPath
      ? { instructionsPath: project.config.instructionsPath }
      : {})
  }
}

export function normalizeBotProjectUpdate<
  T extends { projectId?: string | null; projectOwned?: boolean; projectSecretGrants?: string[] }
>(existingProjectId: string | null | undefined, updates: T): T {
  const projectChanged =
    updates.projectId !== undefined && updates.projectId !== (existingProjectId ?? null)
  if (!projectChanged) {
    return updates
  }
  return {
    ...updates,
    ...(updates.projectSecretGrants === undefined ? { projectSecretGrants: [] } : {}),
    ...(updates.projectId === null
      ? { projectOwned: false }
      : updates.projectOwned === undefined
        ? { projectOwned: false }
        : {})
  }
}
