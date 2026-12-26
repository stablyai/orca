import { describe, expect, it } from 'vitest'
import type { Project } from '../../project/project-types'
import { applyBotUpdates } from '../../rpc-contract/bots-params'
import { BotSchema } from '../core/bot-record-schemas'
import { normalizeBotProjectUpdate, resolveBotProjectContext } from './bot-project-context'
import {
  filterUpperSidebarBots,
  findProjectBotForWorktree,
  pickProjectBotName,
  resolveProjectBotPrimaryWorktree
} from './project-bot'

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
    expect(parsed.projectSecretGrants).toEqual([])
  })

  it('clears projectOwned when unlinking or switching projects and tolerates malformed saved flags', () => {
    const baseBot = BotSchema.parse({
      id: 'bot_proj',
      name: 'Acme Platform',
      agent: 'claude',
      hostId: 'local',
      folder: 'acme-platform',
      folderWorkspaceId: 'fw_proj',
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      linear: null,
      github: null,
      chatSessionId: null,
      projectId: 'proj_acme',
      projectOwned: true,
      createdAt: 1000,
      updatedAt: 1000
    })
    expect(baseBot.projectOwned).toBe(true)

    const malformed = BotSchema.parse({ ...baseBot, projectOwned: 'yes' })
    expect(malformed.projectOwned).toBeUndefined()

    const unlinked = applyBotUpdates(
      baseBot,
      normalizeBotProjectUpdate(baseBot.projectId, { projectId: null })
    )
    expect(unlinked.projectId).toBeUndefined()
    expect(unlinked.projectOwned).toBeUndefined()

    const switched = applyBotUpdates(
      baseBot,
      normalizeBotProjectUpdate(baseBot.projectId, { projectId: 'proj_other' })
    )
    expect(switched.projectId).toBe('proj_other')
    expect(switched.projectOwned).toBeUndefined()
  })

  it('deduplicates Project Bots from the upper Bots list without hiding standalone or orphaned bots', () => {
    const bots = [
      { id: 'b-standalone', projectId: 'proj_acme' },
      { id: 'b-project', projectId: 'proj_acme', projectOwned: true },
      { id: 'b-orphan', projectId: 'proj_deleted', projectOwned: true }
    ]
    const visibleProjects = new Set(['proj_acme'])

    expect(filterUpperSidebarBots(bots, visibleProjects, true).map((b) => b.id)).toEqual([
      'b-standalone',
      'b-orphan'
    ])
    expect(filterUpperSidebarBots(bots, visibleProjects, false).map((b) => b.id)).toEqual([
      'b-standalone',
      'b-project',
      'b-orphan'
    ])
    expect(
      pickProjectBotName('Acme Platform', [
        { name: 'Acme Platform' },
        { name: 'Acme Platform Bot' }
      ])
    ).toBe('Acme Platform Bot 2')
  })

  it('resolves a Project Bot primary worktree and maps project/worker worktrees back to their Project Bot', () => {
    const repo = {
      id: 'repo-api',
      connectionId: null,
      executionHostId: null
    }
    const setups = [
      {
        projectId: 'proj_acme',
        hostId: 'local' as const,
        repoId: 'repo-api'
      }
    ]
    const archivedMain = {
      id: 'wt-archived',
      repoId: 'repo-api',
      hostId: 'local' as const,
      isMainWorktree: true,
      isArchived: true
    }
    const mainWorktree = {
      id: 'wt-main',
      repoId: 'repo-api',
      hostId: 'local' as const,
      isMainWorktree: true,
      isArchived: false
    }
    const workerWorktree = {
      id: 'wt-worker',
      repoId: 'repo-api',
      hostId: 'local' as const,
      isMainWorktree: false,
      isArchived: false,
      botOwner: { botId: 'bot_proj', installationId: 'inst-1', how: 'created' as const }
    }
    const projectBot = {
      id: 'bot_proj',
      hostId: 'local' as const,
      projectId: 'proj_acme',
      projectOwned: true
    }

    const primary = resolveProjectBotPrimaryWorktree({
      bot: projectBot,
      projects: [sampleProject],
      projectHostSetups: setups,
      repos: [repo],
      worktreesByRepo: { 'repo-api': [archivedMain, workerWorktree, mainWorktree] }
    })
    expect(primary?.worktree.id).toBe('wt-main')
    expect(primary?.repo.id).toBe('repo-api')

    const standalone = resolveProjectBotPrimaryWorktree({
      bot: { hostId: 'local', projectId: 'proj_acme' },
      projects: [sampleProject],
      projectHostSetups: setups,
      repos: [repo],
      worktreesByRepo: { 'repo-api': [mainWorktree] }
    })
    expect(standalone).toBeNull()

    expect(
      findProjectBotForWorktree({
        worktree: workerWorktree,
        repo,
        bots: [projectBot],
        projects: [sampleProject],
        projectHostSetups: setups
      })?.id
    ).toBe('bot_proj')

    expect(
      findProjectBotForWorktree({
        worktree: mainWorktree,
        repo,
        bots: [projectBot],
        projects: [sampleProject],
        projectHostSetups: setups
      })?.id
    ).toBe('bot_proj')
  })
})
