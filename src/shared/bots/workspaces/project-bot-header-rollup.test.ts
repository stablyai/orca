import { describe, expect, it } from 'vitest'
import type { Project } from '../../project/project-types'
import { getFolderWorkspaceHostIdentity } from '../../folder-workspaces/folder-workspace-worktree'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import type { Worktree } from '../../worktree/types'
import { getBotHiddenWorktreeIdentities, getBotHomes } from './bot-homes'
import {
  computeRepresentedProjectBotKeys,
  findProjectBotForWorktree,
  projectBotHostKey,
  rollUpProjectBotHeaderStatus,
  selectProjectBotHeaderRollupWorktrees
} from './project-bot'

const sampleProject: Project = {
  id: 'proj_acme',
  displayName: 'Acme Platform',
  badgeColor: '#146c54',
  isStandalone: true,
  members: [{ id: 'm-api', displayName: 'api', kind: 'git', repoId: 'repo-api' }],
  sourceRepoIds: ['repo-api'],
  createdAt: 1000,
  updatedAt: 2000
}

describe('Project Bot worker visibility and header rollup', () => {
  it('hides private Project Bot worker worktrees from Projects while keeping top-level, promoted, and owner worktrees visible with Project Bot identity', () => {
    const projectBot = {
      id: 'bot_acme',
      hostId: 'local' as const,
      projectId: 'proj_acme',
      projectOwned: true,
      folderWorkspaceId: 'fw_acme'
    }
    const upperBot = {
      id: 'bot_helper',
      hostId: 'local' as const,
      folderWorkspaceId: 'fw_helper'
    }
    const bots = [projectBot, upperBot]
    const folders = [
      { id: 'fw_acme', connectionId: null, executionHostId: null },
      { id: 'fw_helper', connectionId: null, executionHostId: null }
    ]
    const repo = { id: 'repo-api', connectionId: null, executionHostId: null }
    const setups = [{ projectId: 'proj_acme', repoId: 'repo-api' }]
    const makeWorktree = (
      id: string,
      botOwner?: Worktree['botOwner'],
      overrides: Partial<Worktree> = {}
    ): Worktree => ({
      id,
      repoId: 'repo-api',
      hostId: 'local',
      path: id.split('::')[1] ?? '/work',
      head: 'abc1234',
      branch: 'refs/heads/feat',
      isBare: false,
      isMainWorktree: false,
      displayName: 'feat',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0,
      ...(botOwner ? { botOwner } : {}),
      ...overrides
    })

    const privateWorker = makeWorktree('repo-api::/work/private-worker', {
      botId: 'bot_acme',
      installationId: 'inst-1',
      how: 'created'
    })
    const nestedPrivateChild = makeWorktree('repo-api::/work/private-worker-child', {
      botId: 'bot_acme',
      installationId: 'inst-1',
      how: 'created'
    })
    const topLevelFeature = makeWorktree('repo-api::/work/top-level-feature', {
      botId: 'bot_acme',
      installationId: 'inst-1',
      how: 'created',
      placement: 'top-level'
    })
    const ownerFeature = makeWorktree('repo-api::/work/owner-feature')
    const upperBotChild = makeWorktree('repo-api::/work/helper-child', {
      botId: 'bot_helper',
      installationId: 'inst-1',
      how: 'created'
    })
    const upperBotTopLevel = makeWorktree('repo-api::/work/helper-top-level', {
      botId: 'bot_helper',
      installationId: 'inst-1',
      how: 'created',
      placement: 'top-level'
    })

    const childrenByParent = new Map<string, Worktree[]>([
      [getFolderWorkspaceHostIdentity(folders[0]!), [privateWorker]],
      [getWorktreeHostIdentity(privateWorker), [nestedPrivateChild]],
      [getFolderWorkspaceHostIdentity(folders[1]!), [upperBotChild]]
    ])

    const represented = computeRepresentedProjectBotKeys({
      bots,
      projects: [sampleProject],
      projectHostSetups: setups,
      repos: [repo],
      projectsGroupedByRepo: true
    })
    const homes = getBotHomes(bots, folders)
    const computeHidden = (
      rows: readonly Worktree[],
      children: ReadonlyMap<string, readonly Worktree[]>
    ) =>
      getBotHiddenWorktreeIdentities(
        homes.map(({ home }) => home),
        children,
        {
          rows,
          owners: homes.map(({ bot }) => ({
            botId: bot.id,
            hostId: bot.hostId,
            installationId: 'inst-1',
            ...(represented.has(projectBotHostKey(bot)) ? { allowTopLevelInProjects: true } : {})
          }))
        }
      )

    const hidden = computeHidden(
      [
        privateWorker,
        nestedPrivateChild,
        topLevelFeature,
        ownerFeature,
        upperBotChild,
        upperBotTopLevel
      ],
      childrenByParent
    )

    // Private Project Bot worker worktrees (and their children) are hidden from Projects by default.
    expect(hidden.has(getWorktreeHostIdentity(privateWorker))).toBe(true)
    expect(hidden.has(getWorktreeHostIdentity(nestedPrivateChild))).toBe(true)
    // Explicit top-level feature worktrees (`--no-parent` / `new-top-level`) and owner worktrees stay visible.
    expect(hidden.has(getWorktreeHostIdentity(topLevelFeature))).toBe(false)
    expect(hidden.has(getWorktreeHostIdentity(ownerFeature))).toBe(false)
    // Native upper-sidebar Bots still hide both child and top-level worktrees from Projects.
    expect(hidden.has(getWorktreeHostIdentity(upperBotChild))).toBe(true)
    expect(hidden.has(getWorktreeHostIdentity(upperBotTopLevel))).toBe(true)

    // Promoting a private worker (`worktree set --no-parent` clears botOwner + lineage) makes it visible in Projects
    // while keeping its branch and first-class Project Bot sub-session identity intact.
    const promotedWorker: Worktree = {
      ...privateWorker,
      botOwner: undefined
    }
    const hiddenAfterPromote = computeHidden(
      [promotedWorker, topLevelFeature, ownerFeature],
      new Map()
    )
    expect(hiddenAfterPromote.has(getWorktreeHostIdentity(promotedWorker))).toBe(false)
    for (const visibleWorktree of [ownerFeature, topLevelFeature, promotedWorker]) {
      expect(
        findProjectBotForWorktree({
          worktree: visibleWorktree,
          repo,
          bots: [projectBot],
          projects: [sampleProject],
          projectHostSetups: setups
        })?.id
      ).toBe('bot_acme')
    }
  })

  it('rolls up hidden private worker status, permission asks, and unread state onto the Project header even while expanded', () => {
    const privateWorking = {
      id: 'repo-api::/work/w-working',
      isArchived: false,
      isUnread: false,
      botOwner: { botId: 'bot_acme', installationId: 'inst-1', how: 'created' as const }
    }
    const privateAsking = {
      id: 'repo-api::/work/w-asking',
      isArchived: false,
      isUnread: true,
      botOwner: { botId: 'bot_acme', installationId: 'inst-1', how: 'created' as const }
    }
    const topLevelVisible = {
      id: 'repo-api::/work/w-feature',
      isArchived: false,
      isUnread: true,
      botOwner: {
        botId: 'bot_acme',
        installationId: 'inst-1',
        how: 'created' as const,
        placement: 'top-level' as const
      }
    }
    const ownerVisible = {
      id: 'repo-api::/work/w-owner',
      isArchived: false,
      isUnread: false
    }

    // Expanded with Hide bot workspaces on: only hidden private workers roll up (top-level/owner rows already show in sidebar).
    const expandedSelection = selectProjectBotHeaderRollupWorktrees({
      workerWorktrees: [privateWorking, privateAsking, topLevelVisible],
      projectWorktrees: [privateWorking, privateAsking, topLevelVisible, ownerVisible],
      collapsed: false,
      hideBotCreatedWorkspaces: true
    })
    expect(expandedSelection.worktrees.map((w) => w.id)).toEqual([
      privateWorking.id,
      privateAsking.id
    ])
    expect([...expandedSelection.hiddenWorkerIds]).toEqual([privateWorking.id, privateAsking.id])

    // Permission outranks working and increments hiddenWorkerAsks; unread propagates.
    expect(
      rollUpProjectBotHeaderStatus({
        worktrees: expandedSelection.worktrees,
        statuses: new Map([
          [privateWorking.id, 'working'],
          [privateAsking.id, 'permission']
        ]),
        hiddenWorkerIds: expandedSelection.hiddenWorkerIds
      })
    ).toEqual({
      status: 'permission',
      unread: true,
      hiddenWorkerAsks: 1
    })

    // Working rolls up when no worker is asking.
    expect(
      rollUpProjectBotHeaderStatus({
        worktrees: expandedSelection.worktrees,
        statuses: new Map([
          [privateWorking.id, 'working'],
          [privateAsking.id, 'active']
        ]),
        hiddenWorkerIds: expandedSelection.hiddenWorkerIds
      })
    ).toEqual({
      status: 'working',
      unread: true,
      hiddenWorkerAsks: 0
    })

    // Collapsed: both hidden workers and visible project worktrees roll up (deduplicated).
    const collapsedSelection = selectProjectBotHeaderRollupWorktrees({
      workerWorktrees: [privateWorking, topLevelVisible],
      projectWorktrees: [privateWorking, topLevelVisible, ownerVisible],
      collapsed: true,
      hideBotCreatedWorkspaces: true
    })
    expect(collapsedSelection.worktrees.map((w) => w.id)).toEqual([
      privateWorking.id,
      topLevelVisible.id,
      ownerVisible.id
    ])
    expect(
      rollUpProjectBotHeaderStatus({
        worktrees: collapsedSelection.worktrees,
        statuses: new Map([
          [privateWorking.id, 'active'],
          [topLevelVisible.id, 'failed'],
          [ownerVisible.id, 'monitoring']
        ]),
        hiddenWorkerIds: collapsedSelection.hiddenWorkerIds
      })
    ).toEqual({
      status: 'monitoring',
      unread: true,
      hiddenWorkerAsks: 0
    })

    // When Hide bot workspaces is off and expanded, workers are visible in the sidebar so nothing rolls up.
    const shownSelection = selectProjectBotHeaderRollupWorktrees({
      workerWorktrees: [privateWorking],
      projectWorktrees: [privateWorking, ownerVisible],
      collapsed: false,
      hideBotCreatedWorkspaces: false
    })
    expect(shownSelection.worktrees).toEqual([])
    expect(shownSelection.hiddenWorkerIds.size).toBe(0)
  })
})
