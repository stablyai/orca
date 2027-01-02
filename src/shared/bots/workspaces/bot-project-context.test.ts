import { describe, expect, it } from 'vitest'
import type { Project } from '../../project/project-types'
import {
  botCreateProjectBindingParams,
  BotSchema,
  isPrimaryBoundProject
} from '../core/bot-record-schemas'
import { resolveBotProjectContext } from './bot-project-context'

const sampleProject: Project = {
  id: 'proj_acme',
  displayName: 'Acme Platform',
  badgeColor: '#146c54',
  isStandalone: true,
  members: [
    { id: 'm-api', displayName: 'api', kind: 'git', repoId: 'repo-api' },
    { id: 'm-web', displayName: 'web', kind: 'git', repoId: 'repo-web' }
  ],
  config: {
    instructionsPath: 'AGENTS.md',
    agentDefaults: { agent: 'claude', model: 'claude-fable-5-2' },
    secretDeclarations: [
      { name: 'DATABASE_URL', required: true },
      { name: 'DEPLOY_KEY', required: true }
    ]
  },
  sourceRepoIds: ['repo-api'],
  createdAt: 1000,
  updatedAt: 2000
}

describe('Bot optional Project binding', () => {
  it('inherits Project repos/config and enforces explicit owner-only secret grants', () => {
    const ownerCtx = resolveBotProjectContext({
      bot: {
        projectId: 'proj_acme',
        projectSecretGrants: ['DATABASE_URL', 'UNDECLARED_SECRET'],
        skillProjects: ['repo-extra']
      },
      projects: [sampleProject],
      isOwnerTurn: true
    })

    expect(ownerCtx.mode).toBe('project')
    expect(ownerCtx.effectiveSkillRepoIds).toEqual(['repo-api', 'repo-web', 'repo-extra'])
    // Only explicitly granted AND project-declared secrets are allowed (no ambient DEPLOY_KEY or UNDECLARED_SECRET).
    expect(ownerCtx.grantedSecretNames).toEqual(['DATABASE_URL'])
    expect(ownerCtx.instructionsPath).toBe('AGENTS.md')

    // Non-owner teammate turns receive zero owner secret grants.
    const teammateCtx = resolveBotProjectContext({
      bot: {
        projectId: 'proj_acme',
        projectSecretGrants: ['DATABASE_URL']
      },
      projects: [sampleProject],
      isOwnerTurn: false
    })
    expect(teammateCtx.grantedSecretNames).toEqual([])
  })

  it('resolves several bound Projects, merging repos, config and declared secrets', () => {
    const second: Project = {
      ...sampleProject,
      id: 'proj_ops',
      displayName: 'Ops',
      members: [{ id: 'm-ops', displayName: 'ops', kind: 'git', repoId: 'repo-ops' }],
      config: {
        secretDeclarations: [{ name: 'OPS_TOKEN' }],
        mcpServers: { ops: { enabled: true } }
      },
      sourceRepoIds: []
    }
    const ctx = resolveBotProjectContext({
      bot: {
        projectId: 'proj_acme',
        projectIds: ['proj_acme', 'proj_ops', 'missing'],
        projectSecretGrants: ['DATABASE_URL', 'OPS_TOKEN', 'UNDECLARED'],
        skillProjects: ['repo-extra']
      },
      projects: [sampleProject, second],
      isOwnerTurn: true
    })

    expect(ctx.mode).toBe('project')
    expect(ctx.project?.id).toBe('proj_acme')
    expect(ctx.projects.map((project) => project.id)).toEqual(['proj_acme', 'proj_ops'])
    expect(ctx.effectiveSkillRepoIds).toEqual(['repo-api', 'repo-web', 'repo-ops', 'repo-extra'])
    expect(ctx.grantedSecretNames).toEqual(['DATABASE_URL', 'OPS_TOKEN'])
    expect(ctx.mcpServers).toEqual({ ops: { enabled: true } })
  })

  it('parses malformed projectSecretGrants as empty array (fail-closed) in BotSchema', () => {
    const baseBot = {
      id: 'bot_1',
      slug: 'helper',
      name: 'Helper',
      agent: 'claude',
      hostId: 'local',
      folder: 'helper',
      folderWorkspaceId: 'fw_1',
      avatar: 'orca',
      avatarColor: '#146c54',
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      linear: null,
      github: null,
      chatSessionId: null,
      projectId: 'proj_acme',
      projectSecretGrants: 'not-an-array',
      createdAt: 1000,
      updatedAt: 1000
    }
    const parsed = BotSchema.parse(baseBot)
    expect(parsed.projectId).toBe('proj_acme')
    expect(parsed.projectIds).toBeUndefined()
    expect(parsed.projectSecretGrants).toEqual([])
  })

  it('parses projectIds from a saved bot', () => {
    const parsed = BotSchema.parse({
      id: 'bot_2',
      name: 'Helper',
      hostId: 'local',
      folder: 'helper',
      folderWorkspaceId: 'fw_1',
      agent: 'claude',
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      linear: null,
      github: null,
      chatSessionId: null,
      projectIds: ['proj_a', 'proj_b'],
      createdAt: 1000,
      updatedAt: 1000
    })
    expect(parsed.projectIds).toEqual(['proj_a', 'proj_b'])
  })

  it('sends only legacy projectId for zero or one Project and projectIds for several', () => {
    expect(botCreateProjectBindingParams([])).toEqual({})
    expect(botCreateProjectBindingParams(['proj_a', 'proj_a'])).toEqual({ projectId: 'proj_a' })
    expect(botCreateProjectBindingParams(['proj_a', 'proj_b'])).toEqual({
      projectIds: ['proj_a', 'proj_b']
    })
  })

  it('keeps the primary Project on the first bound id even when it is missing', () => {
    const bot = { projectId: 'missing', projectIds: ['missing', 'proj_b'] }
    expect(isPrimaryBoundProject(bot, 'missing')).toBe(true)
    expect(isPrimaryBoundProject(bot, 'proj_b')).toBe(false)
  })
})
