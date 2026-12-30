import { describe, expect, it } from 'vitest'
import type { Project } from '../../project/project-types'
import { applyBotUpdates } from '../../rpc-contract/bots-params'
import { BotRemoteOfferCreateParams } from '../../rpc-contract/bot-remote-offer-params'
import { BotSchema } from '../core/bot-record-schemas'
import { getBotHiddenWorktreeIdentities, getBotHomes } from './bot-homes'
import { normalizeBotProjectUpdate, resolveBotProjectContext } from './bot-project-context'
import {
  computeRepresentedProjectBotKeys,
  filterSidebarHiddenWorktreeBots,
  filterUpperSidebarBots,
  findProjectBotForFolderWorkspace,
  findProjectBotForHeader,
  findProjectBotForWorktree,
  findReusableProjectBot,
  pickProjectBotName,
  projectBotHostKey,
  resolveProjectBotPrimaryWorktree,
  resolveProjectBotWorkingDirectory,
  selectProjectBotSidebarSubChats
} from './project-bot'
import type { BotChatTreeChat } from '../chat-tree/bot-chat-tree'
import {
  capProjectSharedMemoryText,
  formatProjectSharedMemoryBlock,
  PROJECT_SHARED_MEMORY_MAX_BYTES,
  PROJECT_SHARED_MEMORY_MAX_LINES,
  utf8ByteLength
} from './project-shared-memory'
import { BOT_MEMORY_SEED_INTRO } from '../../bot-memory-lines'
import type { Worktree } from '../../worktree/types'
import { getFolderWorkspaceHostIdentity } from '../../folder-workspaces/folder-workspace-worktree'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'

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

  it('hides only host-qualified Project Bots represented under Projects without losing paired-host bots', () => {
    const localBot = {
      id: 'b-project-local',
      hostId: 'local' as const,
      projectId: 'proj_acme',
      projectOwned: true
    }
    const remoteBot = {
      id: 'b-project-remote',
      hostId: 'runtime:env-1' as const,
      projectId: 'proj_acme',
      projectOwned: true
    }
    const bots = [
      { id: 'b-standalone', hostId: 'local' as const, projectId: 'proj_acme' },
      localBot,
      remoteBot,
      { id: 'b-orphan', hostId: 'local' as const, projectId: 'proj_deleted', projectOwned: true }
    ]
    const localRepo = { id: 'repo-api', connectionId: null, executionHostId: null }

    // Merged header represents only the preferred local Project Bot; the paired-host bot remains visible in upper Bots.
    const mergedRepresented = computeRepresentedProjectBotKeys({
      bots,
      projects: [sampleProject],
      projectHostSetups: [{ projectId: 'proj_acme', repoId: 'repo-api' }],
      repos: [localRepo],
      projectsGroupedByRepo: true
    })
    expect(filterUpperSidebarBots(bots, mergedRepresented).map((b) => b.id)).toEqual([
      'b-standalone',
      'b-project-remote',
      'b-orphan'
    ])

    // Host-scoped headers represent each host's own bot; when both are represented, neither duplicates in upper Bots.
    const hostLocalMatch = findProjectBotForHeader({
      bots,
      projectId: 'proj_acme',
      repo: localRepo,
      headerHostId: 'local'
    })
    const hostRemoteMatch = findProjectBotForHeader({
      bots,
      projectId: 'proj_acme',
      repo: { connectionId: null, executionHostId: 'runtime:env-1' },
      headerHostId: 'runtime:env-1'
    })
    expect(hostLocalMatch?.id).toBe('b-project-local')
    expect(hostRemoteMatch?.id).toBe('b-project-remote')
    const bothRepresented = new Set([
      projectBotHostKey(hostLocalMatch!),
      projectBotHostKey(hostRemoteMatch!)
    ])
    expect(filterUpperSidebarBots(bots, bothRepresented).map((b) => b.id)).toEqual([
      'b-standalone',
      'b-orphan'
    ])

    expect(
      filterUpperSidebarBots(
        bots,
        computeRepresentedProjectBotKeys({
          bots,
          projects: [sampleProject],
          projectHostSetups: [],
          repos: [localRepo],
          projectsGroupedByRepo: false
        })
      ).map((b) => b.id)
    ).toEqual(['b-standalone', 'b-project-local', 'b-project-remote', 'b-orphan'])

    expect(pickProjectBotName('Acme Platform', [])).toBe('Acme Platform Bot')
    expect(pickProjectBotName('Release Bot', [])).toBe('Release Bot')
    expect(
      pickProjectBotName('Acme Platform', [
        { name: 'Acme Platform' },
        { name: 'Acme Platform Bot' }
      ])
    ).toBe('Acme Platform Bot 2')
  })

  it('re-attaches an existing linked bot when Project Bot is re-enabled and rejects projectOwned on remote offers', () => {
    const olderLinked = {
      id: 'b-linked-1',
      projectId: 'proj_acme',
      projectOwned: undefined,
      createdAt: 1000
    }
    const newerLinked = {
      id: 'b-linked-2',
      projectId: 'proj_acme',
      projectOwned: false,
      createdAt: 2000
    }
    const alreadyOwned = {
      id: 'b-owned',
      projectId: 'proj_acme',
      projectOwned: true,
      createdAt: 3000
    }

    // Off -> on re-attaches the earliest linked bot deterministically without creating a duplicate.
    expect(findReusableProjectBot([newerLinked, olderLinked], 'proj_acme')).toEqual({
      bot: olderLinked,
      reattach: true
    })
    // When a Project Bot is already active, reuse it without re-attaching another bot.
    expect(findReusableProjectBot([olderLinked, alreadyOwned], 'proj_acme')).toEqual({
      bot: alreadyOwned,
      reattach: false
    })
    expect(findReusableProjectBot([], 'proj_acme')).toBeNull()

    // Remote offers cannot carry projectOwned.
    expect(
      BotRemoteOfferCreateParams.safeParse({
        name: 'Remote Bot',
        projectId: 'proj_acme',
        projectOwned: true
      }).success
    ).toBe(false)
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

    expect(
      findProjectBotForFolderWorkspace({
        folderWorkspace: { projectId: 'proj_acme', executionHostId: 'local' },
        bots: [projectBot]
      })?.id
    ).toBe('bot_proj')
  })

  it('resolves Project Bot CWD to bound local project checkout and falls back to null on SSH/remote or standalone bots', () => {
    const projectBot = {
      id: 'bot_sdk',
      hostId: 'local' as const,
      projectId: 'proj_acme',
      projectOwned: true
    }

    // Local repo checkout takes priority.
    expect(
      resolveProjectBotWorkingDirectory({
        bot: projectBot,
        projects: [sampleProject],
        projectHostSetups: [
          {
            projectId: 'proj_acme',
            repoId: 'repo-api',
            hostId: 'local',
            path: '/Users/dev/sdk-manager',
            setupState: 'ready'
          }
        ],
        repos: [
          {
            id: 'repo-api',
            path: '/Users/dev/sdk-manager',
            connectionId: null,
            executionHostId: null
          }
        ]
      })
    ).toBe('/Users/dev/sdk-manager')

    // SSH-only repo on a local Project Bot must return null (fall back to bot home, never chdir to remote path).
    expect(
      resolveProjectBotWorkingDirectory({
        bot: projectBot,
        projects: [sampleProject],
        projectHostSetups: [
          {
            projectId: 'proj_acme',
            repoId: 'repo-api',
            hostId: 'ssh:remote-box',
            path: '/srv/sdk-manager',
            connectionId: 'remote-box',
            setupState: 'ready'
          }
        ],
        repos: [
          {
            id: 'repo-api',
            path: '/srv/sdk-manager',
            connectionId: 'remote-box',
            executionHostId: 'ssh:remote-box'
          }
        ],
        hostId: 'local'
      })
    ).toBeNull()

    // Non-projectOwned linked bot never overrides its bot home CWD.
    expect(
      resolveProjectBotWorkingDirectory({
        bot: { hostId: 'local', projectId: 'proj_acme', projectOwned: false },
        projects: [sampleProject],
        projectHostSetups: [],
        repos: [
          {
            id: 'repo-api',
            path: '/Users/dev/sdk-manager',
            connectionId: null,
            executionHostId: null
          }
        ]
      })
    ).toBeNull()

    // sameHostOnly excludes SSH repos from primary worktree resolution for local bots.
    expect(
      resolveProjectBotPrimaryWorktree({
        bot: projectBot,
        projects: [sampleProject],
        projectHostSetups: [],
        repos: [
          {
            id: 'repo-api',
            connectionId: 'remote-box',
            executionHostId: 'ssh:remote-box'
          }
        ],
        worktreesByRepo: {
          'repo-api': [
            {
              id: 'wt-ssh',
              repoId: 'repo-api',
              hostId: 'ssh:remote-box',
              isMainWorktree: true,
              isArchived: false
            }
          ]
        },
        sameHostOnly: true
      })
    ).toBeNull()
  })

  it('caps shared project MEMORY.md at 200 lines / 25 KB UTF-8 safely and skips empty or seed-only files', () => {
    expect(capProjectSharedMemoryText('')).toBeNull()
    expect(capProjectSharedMemoryText('   \n\n  ')).toBeNull()
    expect(capProjectSharedMemoryText(`# Memory\n\n${BOT_MEMORY_SEED_INTRO}\n`)).toBeNull()

    // 250 lines -> capped to 200 lines.
    const manyLines = Array.from({ length: 250 }, (_, i) => `- fact ${i + 1}`).join('\n')
    const cappedLines = capProjectSharedMemoryText(manyLines)
    expect(cappedLines).not.toBeNull()
    expect(cappedLines!.text.split('\n')).toHaveLength(PROJECT_SHARED_MEMORY_MAX_LINES)
    expect(cappedLines!.truncated).toBe(true)
    expect(cappedLines!.omittedLines).toBe(50)

    // Multi-byte CJK + 4-byte emoji payload exceeding 25 KB -> truncated cleanly on UTF-8 code-point boundary.
    const utf8Line = `- ${'项目记忆🚀'.repeat(400)}`
    const hugeUtf8 = Array.from({ length: 10 }, () => utf8Line).join('\n')
    expect(utf8ByteLength(hugeUtf8)).toBeGreaterThan(PROJECT_SHARED_MEMORY_MAX_BYTES)
    const cappedUtf8 = capProjectSharedMemoryText(hugeUtf8)
    expect(cappedUtf8).not.toBeNull()
    expect(cappedUtf8!.truncated).toBe(true)
    expect(utf8ByteLength(cappedUtf8!.text)).toBeLessThanOrEqual(PROJECT_SHARED_MEMORY_MAX_BYTES)
    expect(cappedUtf8!.text).not.toContain('\uFFFD')

    // Formatted block is explicitly read-only and never leaks SOUL.md instructions.
    const block = formatProjectSharedMemoryBlock({
      projectName: 'Acme Platform',
      botName: 'Acme Bot',
      content: '- Use bun for tests',
      truncated: true
    })
    expect(block).toContain('Shared Project Memory (Read-Only)')
    expect(block).toContain('Do NOT edit or write directly to MEMORY.md')
    expect(block).toContain('Use bun for tests')
    expect(block).not.toContain('SOUL.md')
  })

  it('keeps child worktrees of represented Project Bots visible in Projects while hiding upper-sidebar Bot worktrees', () => {
    const projectBot = {
      id: 'bot_parkway',
      hostId: 'local' as const,
      projectId: 'proj_acme',
      projectOwned: true,
      folderWorkspaceId: 'fw_parkway'
    }
    const upperBot = {
      id: 'bot_watsy',
      hostId: 'local' as const,
      folderWorkspaceId: 'fw_watsy'
    }
    const bots = [projectBot, upperBot]
    const folders = [
      { id: 'fw_parkway', connectionId: null, executionHostId: null },
      { id: 'fw_watsy', connectionId: null, executionHostId: null }
    ]
    const makeWorktree = (id: string, botOwner: NonNullable<Worktree['botOwner']>): Worktree => ({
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
      botOwner
    })
    const parkwayChild = makeWorktree('repo-api::/work/parkway-child', {
      botId: 'bot_parkway',
      installationId: 'inst-1',
      how: 'created'
    })
    const watsyChild = makeWorktree('repo-api::/work/watsy-child', {
      botId: 'bot_watsy',
      installationId: 'inst-1',
      how: 'created'
    })

    const childrenByParent = new Map<string, Worktree[]>([
      [getFolderWorkspaceHostIdentity(folders[0]!), [parkwayChild]],
      [getFolderWorkspaceHostIdentity(folders[1]!), [watsyChild]]
    ])

    const represented = computeRepresentedProjectBotKeys({
      bots,
      projects: [sampleProject],
      projectHostSetups: [{ projectId: 'proj_acme', repoId: 'repo-api' }],
      repos: [{ id: 'repo-api', connectionId: null, executionHostId: null }],
      projectsGroupedByRepo: true
    })
    const hiddenOwnerBots = filterSidebarHiddenWorktreeBots(bots, represented)
    const homes = getBotHomes(hiddenOwnerBots, folders)
    const hidden = getBotHiddenWorktreeIdentities(
      homes.map(({ home }) => home),
      childrenByParent,
      {
        rows: [parkwayChild, watsyChild],
        owners: homes.map(({ bot }) => ({
          botId: bot.id,
          hostId: bot.hostId,
          installationId: 'inst-1'
        }))
      }
    )

    // Represented Project Bot's child worktree stays visible under Projects.
    expect(hidden.has(getWorktreeHostIdentity(parkwayChild))).toBe(false)
    // Normal upper-sidebar Bot's child worktree remains hidden from Projects (shown under upper Bots).
    expect(hidden.has(getWorktreeHostIdentity(watsyChild))).toBe(true)
  })

  it('surfaces active and recent non-Home, non-group Project Bot sub-chats for the sidebar while excluding home, closed, group, and stale threads', () => {
    const now = 1_800_000_000_000
    const hour = 60 * 60 * 1000
    const makeChat = (
      overrides: Partial<BotChatTreeChat> & { chatId: string }
    ): BotChatTreeChat => ({
      title: overrides.chatId,
      origin: 'side',
      live: 'idle',
      lastActiveAt: now - hour,
      unread: false,
      closed: false,
      running: [],
      runningTotal: 0,
      finished: [],
      finishedTotal: 0,
      failedTotal: 0,
      ...overrides
    })

    const chats: BotChatTreeChat[] = [
      makeChat({ chatId: 'chat-home', origin: 'home', live: 'replying', lastActiveAt: now }),
      makeChat({ chatId: 'chat-teammate-home', homeOf: 'Alex', lastActiveAt: now }),
      makeChat({
        chatId: 'bot-group-member-1234',
        origin: 'side',
        live: 'replying',
        lastActiveAt: now
      }),
      makeChat({ chatId: 'chat-closed', closed: true, lastActiveAt: now }),
      makeChat({ chatId: 'chat-needs', live: 'needs-you', lastActiveAt: now - 5 * hour }),
      makeChat({
        chatId: 'chat-replying',
        origin: 'automation',
        live: 'replying',
        lastActiveAt: now - 2 * hour
      }),
      makeChat({ chatId: 'chat-unread', unread: true, lastActiveAt: now - 6 * hour }),
      makeChat({ chatId: 'chat-active-old', lastActiveAt: now - 72 * hour }),
      ...Array.from({ length: 7 }, (_, i) =>
        makeChat({ chatId: `chat-idle-${i}`, lastActiveAt: now - (i + 1) * hour })
      ),
      makeChat({ chatId: 'chat-stale', lastActiveAt: now - 49 * hour })
    ]

    const surfaced = selectProjectBotSidebarSubChats(chats, {
      now,
      activeChatId: 'chat-active-old'
    })
    expect(surfaced.map((chat) => chat.chatId)).toEqual([
      'chat-needs',
      'chat-replying',
      'chat-unread',
      'chat-active-old',
      'chat-idle-0',
      'chat-idle-1',
      'chat-idle-2',
      'chat-idle-3',
      'chat-idle-4'
    ])
  })

  it('drops closed-tab sub-chats and collapses duplicate settled automation runs while keeping live or active runs', () => {
    const now = 1_800_000_000_000
    const hour = 60 * 60 * 1000
    const makeChat = (
      overrides: Partial<BotChatTreeChat> & { chatId: string }
    ): BotChatTreeChat => ({
      title: overrides.chatId,
      origin: 'side',
      live: 'idle',
      lastActiveAt: now - hour,
      unread: false,
      closed: false,
      running: [],
      runningTotal: 0,
      finished: [],
      finishedTotal: 0,
      failedTotal: 0,
      ...overrides
    })

    const chats: BotChatTreeChat[] = [
      // Closed tab (settled) drops immediately even if unread/unseen.
      makeChat({
        chatId: 'closed-tab-idle',
        tab: false,
        unread: true,
        unseen: true,
        lastActiveAt: now
      }),
      // Closed-tab background automation run drops once settled.
      makeChat({
        chatId: 'bg-auto-settled',
        origin: 'automation',
        foldableRunOf: 'auto-bg',
        tab: false,
        unread: true,
        lastActiveAt: now
      }),
      // Closed-tab side chat with an unfinished worker stays listed.
      makeChat({
        chatId: 'closed-tab-with-worker',
        origin: 'side',
        tab: false,
        running: [
          {
            key: 'w1',
            title: 'Worker',
            state: 'running',
            startedAt: now,
            dispatchId: 'disp-1'
          }
        ],
        runningTotal: 1
      }),
      // Multiple open/legacy settled runs of the same automation collapse to only the newest run.
      makeChat({
        chatId: 'auto-run-1',
        origin: 'automation',
        foldableRunOf: 'auto-nightly',
        tab: true,
        lastActiveAt: now - 3 * hour
      }),
      makeChat({
        chatId: 'auto-run-2',
        origin: 'automation',
        foldableRunOf: 'auto-nightly',
        tab: true,
        lastActiveAt: now - hour
      }),
      // A currently replying run stays visible alongside the newest settled run.
      makeChat({
        chatId: 'auto-run-live',
        origin: 'automation',
        foldableRunOf: 'auto-nightly',
        tab: false,
        live: 'replying',
        lastActiveAt: now - 5 * 60_000
      })
    ]

    const surfaced = selectProjectBotSidebarSubChats(chats, { now })
    expect(surfaced.map((chat) => chat.chatId)).toEqual([
      'auto-run-live',
      'closed-tab-with-worker',
      'auto-run-2'
    ])
  })

  it('matches Project Bot for worktrees and folder workspaces strictly on the same bot host and never on SSH hosts', () => {
    const localBot = {
      id: 'bot_local',
      hostId: 'local' as const,
      projectId: 'proj_acme',
      projectOwned: true
    }
    const pairedBot = {
      id: 'bot_paired',
      hostId: 'runtime:env-1' as const,
      projectId: 'proj_acme',
      projectOwned: true
    }
    const projects = [{ id: 'proj_acme', sourceRepoIds: ['repo-local', 'repo-ssh', 'repo-paired'] }]

    // Local worktree matches local bot.
    expect(
      findProjectBotForWorktree({
        worktree: { id: 'wt-1', repoId: 'repo-local', hostId: 'local' },
        repo: { id: 'repo-local', connectionId: null, executionHostId: 'local' },
        bots: [localBot, pairedBot],
        projects,
        projectHostSetups: []
      })?.id
    ).toBe('bot_local')

    // SSH worktree must not falsely resolve to the local Project Bot.
    expect(
      findProjectBotForWorktree({
        worktree: { id: 'wt-ssh', repoId: 'repo-ssh' },
        repo: { id: 'repo-ssh', connectionId: 'ssh-conn-1', executionHostId: null },
        bots: [localBot],
        projects,
        projectHostSetups: []
      })
    ).toBeNull()

    // Paired runtime worktree must not fall back to local Project Bot when that runtime has no bot.
    expect(
      findProjectBotForWorktree({
        worktree: { id: 'wt-paired', repoId: 'repo-paired', hostId: 'runtime:env-2' },
        repo: { id: 'repo-paired', connectionId: null, executionHostId: 'runtime:env-2' },
        bots: [localBot],
        projects,
        projectHostSetups: []
      })
    ).toBeNull()

    // Paired runtime worktree matches its own runtime's Project Bot.
    expect(
      findProjectBotForWorktree({
        worktree: { id: 'wt-paired', repoId: 'repo-paired', hostId: 'runtime:env-1' },
        repo: { id: 'repo-paired', connectionId: null, executionHostId: 'runtime:env-1' },
        bots: [localBot, pairedBot],
        projects,
        projectHostSetups: []
      })?.id
    ).toBe('bot_paired')

    // SSH folder workspace never matches a local Project Bot.
    expect(
      findProjectBotForFolderWorkspace({
        folderWorkspace: {
          projectId: 'proj_acme',
          connectionId: 'ssh-conn-1',
          executionHostId: 'ssh:ssh-conn-1'
        },
        bots: [localBot]
      })
    ).toBeNull()
  })
})
