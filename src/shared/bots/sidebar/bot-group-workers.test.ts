import { describe, expect, it } from 'vitest'
import type { BotGroup } from '../groups/bot-group-schema'
import type { BotChatTreeChat, BotChatTreeWorker } from '../chat-tree/bot-chat-tree'
import { botOwnChatTree } from '../chat-tree/bot-chat-tree'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../../execution-host/execution-host'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostIdentity } from '../../folder-workspaces/folder-workspace-worktree'
import {
  buildBotWorkerOwners,
  type SidebarRevealOwner
} from '../../sidebar-list/sidebar-reveal-target'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import type { Worktree, WorkspaceBotOwner } from '../../worktree/types'
import { DEFAULT_BOT_SIDEBAR_VIEW, normalizeBotSidebarView } from './bot-sidebar-view'
import {
  botGroupWorkersFoldKey,
  countGroupWorkerStatuses,
  createBotGroupSessionLookup,
  filterBotWorkspacesExcludingGroupSessions,
  isBotGroupFolded,
  partitionBotAndGroupWorkers,
  resolveGroupWorkerOwnerBot,
  resolveWorkerBotGroup,
  selectBotGroupFoldedRowLine,
  toggleBotGroupFold
} from './bot-group-workers'

const REMOTE_HOST: ExecutionHostId = 'runtime:env-remote'

type TestBot = {
  id: string
  name: string
  avatar: string
  avatarColor: string
  folderWorkspaceId: string
  chatSessionId: string
  hostId: ExecutionHostId
}

function makeBot(
  id: string,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID,
  overrides: Partial<Omit<TestBot, 'hostId'>> = {}
): TestBot {
  return {
    id,
    name: `Bot ${id}`,
    avatar: 'mascot:otter',
    avatarColor: 'amber',
    folderWorkspaceId: `home-${id}`,
    chatSessionId: `home-chat-${id}`,
    hostId,
    ...overrides
  }
}

function makeGroup(
  id: string,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID,
  overrides: Partial<Omit<BotGroup, 'hostId'>> = {}
): Omit<BotGroup, 'hostId'> & { hostId: ExecutionHostId } {
  return {
    id,
    name: `Product ${id}`,
    hostId,
    revision: 1,
    folder: `group-${id}`,
    folderWorkspaceId: `group-home-${id}`,
    createdAt: 1,
    members: [],
    replyMode: { kind: 'mentions' },
    ...overrides
  }
}

function makeHome(
  id: string,
  executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): Pick<FolderWorkspace, 'id' | 'connectionId' | 'executionHostId'> {
  return { id, connectionId: undefined, executionHostId }
}

function makeWorktree(id: string, overrides: Partial<Worktree> = {}): Worktree {
  return {
    id,
    repoId: 'repo-1',
    path: `/repo/${id}`,
    head: 'abc123',
    branch: id,
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    ...overrides
  }
}

function ownerStamp(
  botId: string,
  installationId: string,
  originChatSessionId?: string,
  extra: Partial<WorkspaceBotOwner> = {}
): WorkspaceBotOwner {
  return {
    installationId,
    botId,
    how: 'created',
    ...(originChatSessionId ? { originChatSessionId } : {}),
    ...extra
  }
}

describe('bot-group-workers provenance and partitioning', () => {
  it('routes main-chat and thread-chat group workers under the group row in strictly one place', () => {
    const lead = makeBot('lead')
    const reviewer = makeBot('reviewer')
    const leadHome = makeHome(lead.folderWorkspaceId)
    const reviewerHome = makeHome(reviewer.folderWorkspaceId)
    const alpha = makeGroup('alpha', LOCAL_EXECUTION_HOST_ID, {
      name: 'Product Alpha',
      members: [
        { botId: 'lead', sessionId: 'bot-group-member-alpha-lead' },
        { botId: 'reviewer', sessionId: 'bot-group-member-alpha-reviewer' }
      ],
      formerSessionIds: ['bot-group-member-alpha-former'],
      threads: [
        {
          id: 'bot-group-thread-1',
          createdAt: 2,
          title: 'Launch checklist',
          members: [{ botId: 'lead', sessionId: 'bot-group-member-alpha-thread-lead' }]
        }
      ]
    })
    const alphaHome = makeHome(alpha.folderWorkspaceId)

    const wMain = makeWorktree('w-main', {
      displayName: 'Build billing',
      botOwner: ownerStamp('lead', 'inst-local', 'bot-group-member-alpha-lead')
    })
    const wThread = makeWorktree('w-thread', {
      displayName: 'Verify launch',
      botOwner: ownerStamp('lead', 'inst-local', 'bot-group-member-alpha-thread-lead')
    })
    const wFormer = makeWorktree('w-former', {
      displayName: 'Legacy cleanup',
      botOwner: ownerStamp('reviewer', 'inst-local', 'bot-group-member-alpha-former')
    })
    const wReviewer = makeWorktree('w-reviewer', {
      displayName: 'Audit PR',
      botOwner: ownerStamp('reviewer', 'inst-local', 'bot-group-member-alpha-reviewer')
    })
    const wHome = makeWorktree('w-home', {
      displayName: 'Product Alpha - Home side quest',
      branch: 'product-alpha',
      botOwner: ownerStamp('lead', 'inst-local', lead.chatSessionId!)
    })

    const childrenByParent = new Map<string, readonly Worktree[]>([
      [getFolderWorkspaceHostIdentity(leadHome), [wMain, wThread, wHome]],
      [getFolderWorkspaceHostIdentity(reviewerHome), [wFormer, wReviewer]]
    ])

    const partitioned = partitionBotAndGroupWorkers({
      bots: [
        { entryKey: 'local/lead', bot: lead, home: leadHome, installationId: 'inst-local' },
        {
          entryKey: 'local/reviewer',
          bot: reviewer,
          home: reviewerHome,
          installationId: 'inst-local'
        }
      ],
      groups: [
        {
          entryKey: 'local/alpha',
          group: alpha,
          home: alphaHome,
          installationId: 'inst-local'
        }
      ],
      childrenByParentIdentity: childrenByParent,
      stampedRows: [wMain, wThread, wFormer, wReviewer, wHome],
      placement: 'group'
    })

    const leadResult = partitioned.byBotEntryKey.get('local/lead')!
    const reviewerResult = partitioned.byBotEntryKey.get('local/reviewer')!
    const alphaResult = partitioned.byGroupEntryKey.get('local/alpha')!

    expect(alphaResult.childWorktrees.map((w) => w.id)).toEqual([
      'w-reviewer',
      'w-main',
      'w-former',
      'w-thread'
    ])
    // Group-originated workers are removed from their owning bot rows (single-place placement).
    expect(leadResult.childWorktrees.map((w) => w.id)).toEqual(['w-home'])
    expect(reviewerResult.childWorktrees.map((w) => w.id)).toEqual([])
    // Each worker nested under the group resolves its exact owning bot for avatar rendering.
    expect(alphaResult.ownerBotByIdentity.get(getWorktreeHostIdentity(wMain))?.id).toBe('lead')
    expect(alphaResult.ownerBotByIdentity.get(getWorktreeHostIdentity(wThread))?.id).toBe('lead')
    expect(alphaResult.ownerBotByIdentity.get(getWorktreeHostIdentity(wFormer))?.id).toBe(
      'reviewer'
    )
    expect(alphaResult.ownerBotByIdentity.get(getWorktreeHostIdentity(wReviewer))?.id).toBe(
      'reviewer'
    )
  })

  it('never matches on workspace displayName or branch title', () => {
    const alpha = makeGroup('alpha', LOCAL_EXECUTION_HOST_ID, {
      name: 'Billing',
      members: [{ botId: 'lead', sessionId: 'bot-group-member-billing' }]
    })
    const lookup = createBotGroupSessionLookup([alpha])
    const sideChatWorker = makeWorktree('w-title-match', {
      displayName: 'Billing',
      branch: 'Billing',
      botOwner: ownerStamp('lead', 'inst-local', 'side-chat-123')
    })
    const noOriginWorker = makeWorktree('w-no-origin', {
      displayName: 'Billing',
      botOwner: ownerStamp('lead', 'inst-local', undefined)
    })
    const releasedWorker = makeWorktree('w-released', {
      displayName: 'Billing',
      botOwner: ownerStamp('lead', 'inst-local', 'bot-group-member-billing', { released: true })
    })

    expect(resolveWorkerBotGroup(sideChatWorker, LOCAL_EXECUTION_HOST_ID, lookup)).toBeUndefined()
    expect(resolveWorkerBotGroup(noOriginWorker, LOCAL_EXECUTION_HOST_ID, lookup)).toBeUndefined()
    expect(resolveWorkerBotGroup(releasedWorker, LOCAL_EXECUTION_HOST_ID, lookup)).toBeUndefined()
  })

  it('falls back under the owning bot row when the originating group is missing or deleted', () => {
    const lead = makeBot('lead')
    const leadHome = makeHome(lead.folderWorkspaceId)
    const deletedGroupWorker = makeWorktree('w-deleted-group', {
      botOwner: ownerStamp('lead', 'inst-local', 'bot-group-member-deleted-room')
    })
    const otherGroup = makeGroup('other', LOCAL_EXECUTION_HOST_ID, {
      members: [{ botId: 'lead', sessionId: 'bot-group-member-other-room' }]
    })

    const partitioned = partitionBotAndGroupWorkers({
      bots: [{ entryKey: 'local/lead', bot: lead, home: leadHome, installationId: 'inst-local' }],
      groups: [
        {
          entryKey: 'local/other',
          group: otherGroup,
          home: makeHome(otherGroup.folderWorkspaceId),
          installationId: 'inst-local'
        }
      ],
      childrenByParentIdentity: new Map([
        [getFolderWorkspaceHostIdentity(leadHome), [deletedGroupWorker]]
      ]),
      stampedRows: [deletedGroupWorker],
      placement: 'group'
    })

    expect(partitioned.byBotEntryKey.get('local/lead')!.childWorktrees.map((w) => w.id)).toEqual([
      'w-deleted-group'
    ])
    expect(partitioned.byGroupEntryKey.get('local/other')!.childWorktrees).toEqual([])
  })

  it('enforces host-scoped isolation for twin group IDs and twin session IDs across local and paired hosts', () => {
    const localBot = makeBot('bot-1', LOCAL_EXECUTION_HOST_ID, { avatar: 'mascot:cat' })
    const remoteBot = makeBot('bot-1', REMOTE_HOST, { avatar: 'mascot:dog' })
    const localHome = makeHome(localBot.folderWorkspaceId, LOCAL_EXECUTION_HOST_ID)
    const remoteHome = makeHome(remoteBot.folderWorkspaceId, REMOTE_HOST)

    const localGroup = makeGroup('shared-group-id', LOCAL_EXECUTION_HOST_ID, {
      members: [{ botId: 'bot-1', sessionId: 'bot-group-member-twin-session' }]
    })
    const remoteGroup = makeGroup('shared-group-id', REMOTE_HOST, {
      members: [{ botId: 'bot-1', sessionId: 'bot-group-member-twin-session' }]
    })

    const localWorker = makeWorktree('w-local', {
      botOwner: ownerStamp('bot-1', 'inst-local', 'bot-group-member-twin-session')
    })
    const remoteWorker = makeWorktree('w-remote', {
      hostId: REMOTE_HOST,
      botOwner: ownerStamp('bot-1', 'inst-remote', 'bot-group-member-twin-session')
    })
    // Local bot dispatched a worktree on the paired host: its owning bot & group live on local.
    const crossHostWorker = makeWorktree('w-cross', {
      hostId: REMOTE_HOST,
      botOwner: ownerStamp('bot-1', 'inst-local', 'bot-group-member-twin-session')
    })

    const partitioned = partitionBotAndGroupWorkers({
      bots: [
        { entryKey: 'local/bot-1', bot: localBot, home: localHome, installationId: 'inst-local' },
        {
          entryKey: `${REMOTE_HOST}/bot-1`,
          bot: remoteBot,
          home: remoteHome,
          installationId: 'inst-remote'
        }
      ],
      groups: [
        {
          entryKey: 'local/shared-group-id',
          group: localGroup,
          home: makeHome(localGroup.folderWorkspaceId, LOCAL_EXECUTION_HOST_ID),
          installationId: 'inst-local'
        },
        {
          entryKey: `${REMOTE_HOST}/shared-group-id`,
          group: remoteGroup,
          home: makeHome(remoteGroup.folderWorkspaceId, REMOTE_HOST),
          installationId: 'inst-remote'
        }
      ],
      childrenByParentIdentity: new Map([
        [getFolderWorkspaceHostIdentity(localHome), [localWorker]],
        [getFolderWorkspaceHostIdentity(remoteHome), [remoteWorker]]
      ]),
      stampedRows: [localWorker, remoteWorker, crossHostWorker],
      placement: 'group'
    })

    const localGroupResult = partitioned.byGroupEntryKey.get('local/shared-group-id')!
    const remoteGroupResult = partitioned.byGroupEntryKey.get(`${REMOTE_HOST}/shared-group-id`)!

    expect(localGroupResult.childWorktrees.map((w) => w.id)).toEqual(['w-cross', 'w-local'])
    expect(remoteGroupResult.childWorktrees.map((w) => w.id)).toEqual(['w-remote'])
    expect(localGroupResult.ownerBotByIdentity.get(getWorktreeHostIdentity(localWorker))).toBe(
      localBot
    )
    expect(localGroupResult.ownerBotByIdentity.get(getWorktreeHostIdentity(crossHostWorker))).toBe(
      localBot
    )
    expect(remoteGroupResult.ownerBotByIdentity.get(getWorktreeHostIdentity(remoteWorker))).toBe(
      remoteBot
    )

    // Avatar owner lookup resolves by (installationId, botId), never mixing twin botIds across hosts.
    const installations = new Map<ExecutionHostId, string>([
      [LOCAL_EXECUTION_HOST_ID, 'inst-local'],
      [REMOTE_HOST, 'inst-remote']
    ])
    expect(resolveGroupWorkerOwnerBot(localWorker, [localBot, remoteBot], installations)).toBe(
      localBot
    )
    expect(resolveGroupWorkerOwnerBot(remoteWorker, [localBot, remoteBot], installations)).toBe(
      remoteBot
    )
    expect(resolveGroupWorkerOwnerBot(crossHostWorker, [localBot, remoteBot], installations)).toBe(
      localBot
    )
  })

  it('moves nested worker lineage subtrees together with their group-originated root', () => {
    const lead = makeBot('lead')
    const leadHome = makeHome(lead.folderWorkspaceId)
    const alpha = makeGroup('alpha', LOCAL_EXECUTION_HOST_ID, {
      members: [{ botId: 'lead', sessionId: 'bot-group-member-alpha' }]
    })
    const parent = makeWorktree('w-parent', {
      botOwner: ownerStamp('lead', 'inst-local', 'bot-group-member-alpha')
    })
    const child = makeWorktree('w-child', {
      botOwner: ownerStamp('lead', 'inst-local', 'bot-group-member-alpha')
    })

    const partitioned = partitionBotAndGroupWorkers({
      bots: [{ entryKey: 'local/lead', bot: lead, home: leadHome, installationId: 'inst-local' }],
      groups: [
        {
          entryKey: 'local/alpha',
          group: alpha,
          home: makeHome(alpha.folderWorkspaceId),
          installationId: 'inst-local'
        }
      ],
      childrenByParentIdentity: new Map([
        [getFolderWorkspaceHostIdentity(leadHome), [parent]],
        [getWorktreeHostIdentity(parent), [child]]
      ]),
      stampedRows: [parent, child],
      placement: 'group'
    })

    const alphaResult = partitioned.byGroupEntryKey.get('local/alpha')!
    expect(alphaResult.childWorktrees.map((w) => w.id)).toEqual(['w-parent'])
    expect(
      alphaResult.lineageChildrenByParentIdentity
        .get(getWorktreeHostIdentity(parent))
        ?.map((w) => w.id)
    ).toEqual(['w-child'])
    expect(alphaResult.ownerBotByIdentity.get(getWorktreeHostIdentity(child))?.id).toBe('lead')
    expect(partitioned.byBotEntryKey.get('local/lead')!.childWorktrees).toEqual([])
  })

  it('keeps all workers under the bot row when placement is set to bot', () => {
    const lead = makeBot('lead')
    const leadHome = makeHome(lead.folderWorkspaceId)
    const alpha = makeGroup('alpha', LOCAL_EXECUTION_HOST_ID, {
      members: [{ botId: 'lead', sessionId: 'bot-group-member-alpha' }]
    })
    const wMain = makeWorktree('w-main', {
      botOwner: ownerStamp('lead', 'inst-local', 'bot-group-member-alpha')
    })

    const partitioned = partitionBotAndGroupWorkers({
      bots: [{ entryKey: 'local/lead', bot: lead, home: leadHome, installationId: 'inst-local' }],
      groups: [
        {
          entryKey: 'local/alpha',
          group: alpha,
          home: makeHome(alpha.folderWorkspaceId),
          installationId: 'inst-local'
        }
      ],
      childrenByParentIdentity: new Map([[getFolderWorkspaceHostIdentity(leadHome), [wMain]]]),
      stampedRows: [wMain],
      placement: 'bot'
    })

    expect(partitioned.byBotEntryKey.get('local/lead')!.childWorktrees.map((w) => w.id)).toEqual([
      'w-main'
    ])
    expect(partitioned.byGroupEntryKey.get('local/alpha')!.childWorktrees).toEqual([])
  })

  it('filters a bot workspace list cleanly by excluded group session IDs', () => {
    const wGroup = makeWorktree('w-group', {
      botOwner: ownerStamp('lead', 'inst-local', 'bot-group-member-alpha')
    })
    const wHome = makeWorktree('w-home', {
      botOwner: ownerStamp('lead', 'inst-local', 'home-chat-lead')
    })
    const wReleased = makeWorktree('w-released', {
      botOwner: ownerStamp('lead', 'inst-local', 'bot-group-member-alpha', { released: true })
    })
    const excluded = new Set(['bot-group-member-alpha'])

    expect(
      filterBotWorkspacesExcludingGroupSessions([wGroup, wHome, wReleased], excluded).map(
        (w) => w.id
      )
    ).toEqual(['w-home', 'w-released'])
  })
})

describe('bot-group-workers folded counts, row line, and independent fold keys', () => {
  it('computes exact folded working and permission counts matching folded bot semantics', () => {
    expect(
      countGroupWorkerStatuses(['working', 'monitoring', 'permission', 'active', 'inactive'])
    ).toEqual({ permission: 1, working: 2 })
  })

  it('shows working count line and badge when folded, and restores activity line when unfolded', () => {
    const activityLine = {
      kind: 'activity' as const,
      place: null,
      text: 'You: Ship the fix',
      at: 1_000
    }
    const foldedWorking = selectBotGroupFoldedRowLine({
      folded: true,
      offline: false,
      isWindowMarker: false,
      counts: { permission: 0, working: 3 },
      needsYouCount: 0,
      activityLine
    })
    expect(foldedWorking).toEqual({
      line: { kind: 'workingElsewhere', count: 3 },
      foldedStatus: 'working'
    })

    const foldedPermissionAndWorking = selectBotGroupFoldedRowLine({
      folded: true,
      offline: false,
      isWindowMarker: false,
      counts: { permission: 1, working: 2 },
      needsYouCount: 1,
      activityLine
    })
    expect(foldedPermissionAndWorking).toEqual({
      line: { kind: 'workingElsewhere', count: 2 },
      foldedStatus: 'permission'
    })

    const unfolded = selectBotGroupFoldedRowLine({
      folded: false,
      offline: false,
      isWindowMarker: false,
      counts: { permission: 0, working: 3 },
      needsYouCount: 0,
      activityLine
    })
    expect(unfolded).toEqual({
      line: activityLine,
      foldedStatus: null
    })

    const offline = selectBotGroupFoldedRowLine({
      folded: true,
      offline: true,
      isWindowMarker: false,
      counts: { permission: 1, working: 2 },
      needsYouCount: 0,
      activityLine
    })
    expect(offline).toEqual({
      line: activityLine,
      foldedStatus: null
    })
  })

  it('toggles expand/collapse state independently per host-scoped group ID', () => {
    const localGroup: { hostId: ExecutionHostId; id: string } = {
      hostId: LOCAL_EXECUTION_HOST_ID,
      id: 'product-a'
    }
    const remoteGroup: { hostId: ExecutionHostId; id: string } = {
      hostId: REMOTE_HOST,
      id: 'product-a'
    }

    expect(botGroupWorkersFoldKey(localGroup)).not.toBe(botGroupWorkersFoldKey(remoteGroup))

    let collapsed = new Set<string>()
    expect(isBotGroupFolded(collapsed, localGroup)).toBe(false)
    expect(isBotGroupFolded(collapsed, remoteGroup)).toBe(false)

    collapsed = toggleBotGroupFold(collapsed, localGroup)
    expect(isBotGroupFolded(collapsed, localGroup)).toBe(true)
    expect(isBotGroupFolded(collapsed, remoteGroup)).toBe(false)

    collapsed = toggleBotGroupFold(collapsed, remoteGroup)
    expect(isBotGroupFolded(collapsed, localGroup)).toBe(true)
    expect(isBotGroupFolded(collapsed, remoteGroup)).toBe(true)

    collapsed = toggleBotGroupFold(collapsed, localGroup)
    expect(isBotGroupFolded(collapsed, localGroup)).toBe(false)
    expect(isBotGroupFolded(collapsed, remoteGroup)).toBe(true)
  })
})

describe('botOwnChatTree, botSidebarView, and reveal integration', () => {
  const runningWorker = (id: string): BotChatTreeWorker => ({
    key: id,
    title: id,
    state: 'running',
    startedAt: 1,
    worktreeId: id
  })

  const chatRow = (
    chatId: string,
    origin: BotChatTreeChat['origin'],
    running: BotChatTreeWorker[]
  ): BotChatTreeChat => ({
    chatId,
    title: chatId,
    origin,
    live: 'idle',
    lastActiveAt: 1,
    unread: false,
    closed: false,
    tab: origin === 'home',
    running,
    runningTotal: running.length,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  })

  it('drops listed group room sessions from botOwnChatTree without merging into Home Chat, while keeping deleted-group fallback', () => {
    const tree = {
      chats: [
        chatRow('home', 'home', [runningWorker('w-home')]),
        chatRow('bot-group-member-listed', 'side', [runningWorker('w-listed')]),
        chatRow('bot-group-member-deleted', 'side', [runningWorker('w-deleted')])
      ],
      workspaceChats: {
        'w-home': 'home',
        'w-listed': 'bot-group-member-listed',
        'w-deleted': 'bot-group-member-deleted'
      },
      workspaceChatsByHost: {
        'local\0w-listed': 'bot-group-member-listed',
        'local\0w-deleted': 'bot-group-member-deleted'
      }
    }

    const own = botOwnChatTree(tree, new Set(['bot-group-member-listed']))
    expect(own.chats).toHaveLength(1)
    expect(own.chats[0]!.chatId).toBe('home')
    expect(own.chats[0]!.running.map((w) => w.key)).toEqual(['w-home', 'w-deleted'])
    expect(own.chats[0]!.runningTotal).toBe(2)
    expect(own.workspaceChats).toEqual({
      'w-home': 'home',
      'w-deleted': 'home'
    })
    expect(own.workspaceChatsByHost).toEqual({
      'local\0w-deleted': 'home'
    })
  })

  it('defaults groupWorkersUnder to group and normalizes saved choices', () => {
    expect(DEFAULT_BOT_SIDEBAR_VIEW.groupWorkersUnder).toBe('group')
    expect(normalizeBotSidebarView({}).groupWorkersUnder).toBe('group')
    expect(normalizeBotSidebarView({ groupWorkersUnder: 'bot' }).groupWorkersUnder).toBe('bot')
    expect(normalizeBotSidebarView({ groupWorkersUnder: 'unknown' }).groupWorkersUnder).toBe(
      'group'
    )
  })

  it('maps group-originated workers to the group entryKey in buildBotWorkerOwners', () => {
    const leadHome = makeHome('home-lead')
    const alpha = makeGroup('alpha', LOCAL_EXECUTION_HOST_ID, {
      members: [{ botId: 'lead', sessionId: 'bot-group-member-alpha' }]
    })
    const alphaHome = makeHome(alpha.folderWorkspaceId)
    const wGroup = makeWorktree('w-group', {
      botOwner: ownerStamp('lead', 'inst-local', 'bot-group-member-alpha')
    })
    const wChild = makeWorktree('w-child', {
      botOwner: ownerStamp('lead', 'inst-local', 'bot-group-member-alpha')
    })
    const wHome = makeWorktree('w-home', {
      botOwner: ownerStamp('lead', 'inst-local', 'home-chat-lead')
    })
    const owners: SidebarRevealOwner[] = [
      {
        kind: 'bot',
        entryKey: 'local/lead',
        home: leadHome,
        botId: 'lead',
        hostId: LOCAL_EXECUTION_HOST_ID,
        installationId: 'inst-local',
        paused: false
      },
      {
        kind: 'group',
        entryKey: 'local/alpha',
        home: alphaHome,
        group: alpha,
        hostId: LOCAL_EXECUTION_HOST_ID,
        installationId: 'inst-local',
        paused: false
      }
    ]
    const childrenByParent = new Map<string, readonly Worktree[]>([
      [getFolderWorkspaceHostIdentity(leadHome), [wGroup, wHome]],
      [getWorktreeHostIdentity(wGroup), [wChild]]
    ])

    const resolved = buildBotWorkerOwners(
      owners,
      childrenByParent,
      [wGroup, wChild, wHome],
      'group'
    )
    expect(resolved.get(getWorktreeHostIdentity(wGroup))?.entryKey).toBe('local/alpha')
    expect(resolved.get(getWorktreeHostIdentity(wChild))?.entryKey).toBe('local/alpha')
    expect(resolved.get(getWorktreeHostIdentity(wChild))?.ancestors).toEqual([
      { id: 'w-group', hostId: undefined }
    ])
    expect(resolved.get(getWorktreeHostIdentity(wHome))?.entryKey).toBe('local/lead')
  })
})
