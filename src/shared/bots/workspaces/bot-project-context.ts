import type { Bot } from '../core/bot-record-schemas'
import { projectRepoIds } from '../projects/bot-linked-projects'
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
  bot: Pick<Bot, 'projectId' | 'projectSecretGrants' | 'skillProjects' | 'linkedProjects'>
  projects: readonly Project[]
  /** Required: non-owner turns (e.g. teammates in Slack/Linear) must explicitly pass false so secrets never leak. */
  isOwnerTurn: boolean
  /** Optional secret names declared in repo `orca.yaml` in addition to `project.config.secretDeclarations`. */
  extraDeclaredSecretNames?: readonly string[]
}): ResolvedBotProjectContext {
  const explicitSkillRepos = args.bot.skillProjects ?? []
  const linkedProjects = (args.bot.linkedProjects ?? []).flatMap((link) => {
    const found = args.projects.find((entry) => entry.id === link.projectId)
    return found ? [found] : []
  })
  const linkedSkillRepos = linkedProjects.flatMap((entry) =>
    projectRepoIds(entry, { projectHostSetups: [] })
  )
  const projectId = args.bot.projectId?.trim()
  if (!projectId) {
    return {
      mode: 'standalone',
      project: null,
      members: [],
      effectiveSkillRepoIds: [...new Set([...linkedSkillRepos, ...explicitSkillRepos])],
      grantedSecretNames: []
    }
  }

  const project = args.projects.find((entry) => entry.id === projectId) ?? null
  if (!project) {
    return {
      mode: 'standalone',
      project: null,
      members: [],
      effectiveSkillRepoIds: [...new Set([...linkedSkillRepos, ...explicitSkillRepos])],
      grantedSecretNames: []
    }
  }

  const effectiveSkillRepoIds = [
    ...new Set([
      ...project.sourceRepoIds,
      ...projectRepoIds(project, { projectHostSetups: [] }),
      ...linkedSkillRepos,
      ...explicitSkillRepos
    ])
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
  T extends { projectId?: string | null; projectSecretGrants?: string[] }
>(existingProjectId: string | null | undefined, updates: T): T {
  return updates.projectId !== undefined &&
    updates.projectId !== (existingProjectId ?? null) &&
    updates.projectSecretGrants === undefined
    ? { ...updates, projectSecretGrants: [] }
    : updates
}
