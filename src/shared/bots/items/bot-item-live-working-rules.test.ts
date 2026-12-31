import { describe, expect, it } from 'vitest'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../agent-status/contracts/agent-status-freshness'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { BotGroup } from '../groups/bot-group'
import { botHostKey } from '../hosts/bot-host-key'
import { handedAgentRows } from '../work/bot-activity-handed-agents'
import type { BotActivity } from '../work/bot-activity-model'
import { makeTestBotItem } from './bot-item.test-fixture'
import {
  collectBotExtraWorkingChatSessions,
  collectBotLiveWorkingRows,
  mergeBotLiveWorkingRows,
  type BotLiveSessionStatus,
  type BotLiveWorkingInput
} from './bot-item-live-working'
import {
  botGroupMemberSeats,
  botGroupsMemberSeats,
  movedBotGroupMemberSeats
} from './bot-item-live-working-rules'

const NOW = 1_700_000_000_000
const EMPTY_ACTIVITY: Pick<BotActivity, 'workers' | 'inProgress'> = {
  workers: [],
  inProgress: []
}

function makeBot(id = 'bot-a', overrides: Partial<BotLiveWorkingInput['bot']> = {}) {
  return {
    id,
    name: id === 'bot-a' ? 'Ops Bot' : 'Review Bot',
    hostId: 'local' as const,
    agent: 'codex',
    chatSessionId: `${id}-home`,
    ...overrides
  }
}

function makeStatus(overrides: Partial<BotLiveSessionStatus> = {}): BotLiveSessionStatus {
  return {
    state: 'working',
    prompt: 'Check deploy logs',
    updatedAt: NOW - 5_000,
    stateStartedAt: NOW - 15_000,
    turnStartedAt: NOW - 15_000,
    agentType: 'codex',
    ...overrides
  }
}

function makeGroup(overrides: {
  id: string
  hostId: ExecutionHostId
  name: string
  folderWorkspaceId: string
  members: BotGroup['members']
  threads?: BotGroup['threads']
}) {
  return overrides
}

describe('bot-item-live-working-rules', () => {
  it('assigns group seats only when bot.hostId matches group.hostId while keeping remote subscriptions active', () => {
    const group = makeGroup({
      id: 'grp-local',
      hostId: 'local',
      name: 'Release Room',
      folderWorkspaceId: 'folder-grp-local',
      members: [{ botId: 'shared-bot', sessionId: 'seat-local-main' }],
      threads: [
        {
          id: 'thr-1',
          createdAt: NOW - 30_000,
          title: 'Hotfix',
          members: [{ botId: 'shared-bot', sessionId: 'seat-local-thr' }]
        }
      ]
    })
    const localBot = makeBot('shared-bot', { hostId: 'local', name: 'Local Bot' })
    const remoteBot = makeBot('shared-bot', { hostId: 'ssh:remote-1', name: 'Remote Bot' })
    const label = (g: Pick<BotGroup, 'name' | 'threads'>, threadId?: string) =>
      threadId ? (g.threads?.find((t) => t.id === threadId)?.title ?? 'Thread') : g.name

    expect(botGroupMemberSeats(group, localBot, label)).toEqual([
      {
        sessionId: 'seat-local-main',
        groupId: 'grp-local',
        groupHostId: 'local',
        groupFolderWorkspaceId: 'folder-grp-local',
        roomLabel: 'Release Room'
      },
      {
        sessionId: 'seat-local-thr',
        groupId: 'grp-local',
        groupHostId: 'local',
        groupFolderWorkspaceId: 'folder-grp-local',
        threadId: 'thr-1',
        roomLabel: 'Hotfix'
      }
    ])
    expect(botGroupMemberSeats(group, remoteBot, label)).toEqual([])

    const merged = mergeBotLiveWorkingRows([
      {
        bot: localBot,
        workingItems: [],
        activity: EMPTY_ACTIVITY,
        sessions: [
          {
            sessionId: 'seat-local-main',
            groupRoom: { groupId: 'grp-local', roomLabel: 'Release Room' },
            status: makeStatus({ turnStartedAt: NOW - 5_000 })
          }
        ],
        chatIds: ['seat-local-main', 'seat-local-thr'],
        now: NOW
      },
      {
        bot: remoteBot,
        workingItems: [],
        activity: EMPTY_ACTIVITY,
        sessions: [
          {
            sessionId: 'remote-own-chat',
            title: 'Remote own task',
            status: makeStatus({ turnStartedAt: NOW - 10_000 })
          }
        ],
        chatIds: null,
        now: NOW
      }
    ])

    expect(merged.map((row) => [row.hostId, row.sessionId])).toEqual([
      ['local', 'seat-local-main'],
      ['ssh:remote-1', 'remote-own-chat']
    ])
  })

  it('discovers cross-window group seats for single-bot panel and includes them in rows and header count', () => {
    const bot = makeBot('bot-a', { hostId: 'local' })
    const groups = [
      makeGroup({
        id: 'grp-here',
        hostId: 'local',
        name: 'Local Window Group',
        folderWorkspaceId: 'ws-here',
        members: [{ botId: 'bot-a', sessionId: 'seat-here' }]
      }),
      makeGroup({
        id: 'grp-elsewhere',
        hostId: 'local',
        name: 'Other Window Group',
        folderWorkspaceId: 'ws-elsewhere',
        members: [{ botId: 'bot-a', sessionId: 'seat-elsewhere' }],
        threads: [
          {
            id: 'thr-2',
            createdAt: NOW - 20_000,
            title: 'Triage',
            members: [{ botId: 'bot-a', sessionId: 'seat-elsewhere-thr' }]
          }
        ]
      }),
      makeGroup({
        id: 'grp-remote',
        hostId: 'ssh:remote-1',
        name: 'Remote Host Group',
        folderWorkspaceId: 'ws-remote',
        members: [{ botId: 'bot-a', sessionId: 'seat-remote' }]
      })
    ]
    const label = (g: Pick<BotGroup, 'name' | 'threads'>, threadId?: string) =>
      threadId ? (g.threads?.find((t) => t.id === threadId)?.title ?? 'Thread') : g.name

    const allSeats = botGroupsMemberSeats(groups, bot, label)
    expect(allSeats.map((seat) => seat.sessionId)).toEqual([
      'seat-here',
      'seat-elsewhere',
      'seat-elsewhere-thr'
    ])

    const movedSeats = movedBotGroupMemberSeats(allSeats, bot.hostId, (wsId) => wsId === 'ws-here')
    expect(movedSeats.map((seat) => [seat.groupId, seat.sessionId])).toEqual([
      ['grp-elsewhere', 'seat-elsewhere'],
      ['grp-elsewhere', 'seat-elsewhere-thr']
    ])

    const movedSeatSession = {
      sessionId: 'seat-elsewhere',
      groupRoom: { groupId: 'grp-elsewhere', roomLabel: 'Other Window Group' },
      status: makeStatus({ turnStartedAt: NOW - 8_000 })
    }
    const rows = collectBotLiveWorkingRows({
      bot,
      workingItems: [],
      activity: EMPTY_ACTIVITY,
      sessions: [movedSeatSession],
      chatIds: null,
      now: NOW
    })
    expect(rows.map((row) => [row.title, row.target])).toEqual([
      [
        'Other Window Group',
        {
          kind: 'group-room',
          botId: 'bot-a',
          sessionId: 'seat-elsewhere',
          groupId: 'grp-elsewhere'
        }
      ]
    ])
    expect(
      collectBotExtraWorkingChatSessions({
        bot,
        activity: EMPTY_ACTIVITY,
        sessions: [movedSeatSession],
        chatIds: null,
        now: NOW
      })
    ).toEqual(['seat-elsewhere'])
  })

  it('excludes stale working handed agents and finished-lead monitoring handed agents from In progress', () => {
    const bot = makeBot('bot-a')
    const builtHanded = handedAgentRows(
      [
        // Stale working handed agent: dropped before merge.
        {
          paneKey: 'pane-stale',
          worktreeId: 'repo::/stale',
          entry: {
            state: 'working',
            prompt: 'Hung hook stream',
            stateStartedAt: NOW - AGENT_STATUS_STALE_AFTER_MS - 60_000,
            updatedAt: NOW - AGENT_STATUS_STALE_AFTER_MS - 1_000,
            evidenceObservedAt: NOW - AGENT_STATUS_STALE_AFTER_MS - 1_000
          }
        },
        // Fresh working handed agent: kept.
        {
          paneKey: 'pane-fresh',
          worktreeId: 'repo::/fresh',
          entry: {
            state: 'working',
            prompt: 'Active build',
            stateStartedAt: NOW - 20_000,
            updatedAt: NOW - 5_000,
            evidenceObservedAt: NOW - 5_000
          }
        },
        // Monitoring handed agent whose lead already finished: kept in activity, excluded from live working.
        {
          paneKey: 'pane-lead-done',
          worktreeId: 'repo::/lead-done',
          entry: {
            state: 'working',
            workingMode: 'monitoring',
            prompt: 'Watching dev server',
            stateStartedAt: NOW - 15_000,
            updatedAt: NOW - 5_000,
            evidenceObservedAt: NOW - 5_000,
            mainAgent: { state: 'done', stateStartedAt: NOW - 4_000 }
          }
        },
        // Monitoring handed agent awaiting a Claude task wake-up: stays live.
        {
          paneKey: 'pane-wakeup',
          worktreeId: 'repo::/wakeup',
          entry: {
            state: 'working',
            workingMode: 'monitoring',
            prompt: 'Waiting on Claude subagent wake-up',
            stateStartedAt: NOW - 10_000,
            updatedAt: NOW - 2_000,
            evidenceObservedAt: NOW - 2_000,
            mainAgent: { state: 'done', stateStartedAt: NOW - 3_000 },
            claudeTaskWakeupPending: 'notification'
          }
        },
        // Needs-you handed agent (blocked) is never dropped by working staleness filtering.
        {
          paneKey: 'pane-blocked',
          worktreeId: 'repo::/blocked',
          entry: {
            state: 'blocked',
            prompt: 'Approve deploy',
            stateStartedAt: NOW - AGENT_STATUS_STALE_AFTER_MS - 60_000,
            updatedAt: NOW - AGENT_STATUS_STALE_AFTER_MS - 1_000,
            evidenceObservedAt: NOW - AGENT_STATUS_STALE_AFTER_MS - 1_000
          }
        }
      ],
      NOW
    )

    expect(builtHanded.map((row) => [row.paneKey, row.dot])).toEqual([
      ['pane-fresh', 'working'],
      ['pane-lead-done', 'monitoring'],
      ['pane-wakeup', 'monitoring'],
      ['pane-blocked', 'blocked']
    ])

    const rowsAtRead = collectBotLiveWorkingRows({
      bot,
      workingItems: [],
      activity: { workers: builtHanded, inProgress: [] },
      sessions: [],
      now: NOW
    })
    expect(rowsAtRead.map((row) => row.title)).toEqual([
      'Waiting on Claude subagent wake-up',
      'Active build'
    ])

    // If the cached activity ages past AGENT_STATUS_STALE_AFTER_MS without a refresh, collector also expires it.
    const rowsAfterExpiry = collectBotLiveWorkingRows({
      bot,
      workingItems: [],
      activity: { workers: builtHanded, inProgress: [] },
      sessions: [],
      now: NOW + AGENT_STATUS_STALE_AFTER_MS + 1_000
    })
    expect(rowsAfterExpiry).toEqual([])
  })

  it('deduplicates automation run rows on /clear successor sessions against canonical chat working items', () => {
    const bot = makeBot('bot-a', { chatSessionId: 'home-successor-2' })
    const homeWorkingItem = makeTestBotItem(30, {
      owner: { botId: 'bot-a', name: 'Ops Bot' },
      status: 'working',
      chat: { id: 'home-canonical-1', kind: 'home', title: 'Home Chat' },
      links: []
    })
    const sideWorkingItem = makeTestBotItem(31, {
      owner: { botId: 'bot-a', name: 'Ops Bot' },
      status: 'working',
      chat: { id: 'side-canonical-1', kind: 'chat', title: 'Release chat' },
      links: []
    })
    const canonicalMap = new Map<string, string>([
      ['home-successor-2', 'home-canonical-1'],
      ['side-successor-2', 'side-canonical-1'],
      ['uncovered-successor-2', 'uncovered-canonical-1']
    ])

    const rows = collectBotLiveWorkingRows({
      bot,
      workingItems: [homeWorkingItem, sideWorkingItem],
      activity: {
        workers: [],
        inProgress: [
          // Adopted Home Chat /clear successor: covered by canonical Home working item even with no live session entry.
          {
            kind: 'run',
            key: 'run:r-home-cleared',
            automationId: 'auto-home',
            automationName: 'Home check',
            runId: 'r-home-cleared',
            status: 'dispatched',
            sessionId: 'home-successor-2',
            dot: 'working',
            at: NOW - 10_000
          },
          // Side chat /clear successor: covered by canonical side chat working item via canonicalChatOf.
          {
            kind: 'run',
            key: 'run:r-side-cleared',
            automationId: 'auto-side',
            automationName: 'Side check',
            runId: 'r-side-cleared',
            status: 'dispatched',
            sessionId: 'side-successor-2',
            dot: 'working',
            at: NOW - 8_000
          },
          // Uncovered /clear successor: still appears and matches chatIds scope by canonical chat ID.
          {
            kind: 'run',
            key: 'run:r-uncovered',
            automationId: 'auto-uncovered',
            automationName: 'Uncovered check',
            runId: 'r-uncovered',
            status: 'dispatched',
            sessionId: 'uncovered-successor-2',
            dot: 'working',
            at: NOW - 5_000
          }
        ]
      },
      sessions: [],
      chatIds: ['home-canonical-1', 'side-canonical-1', 'uncovered-canonical-1'],
      canonicalChatOf: (sessionId) => canonicalMap.get(sessionId) ?? null,
      now: NOW
    })

    expect(rows.map((row) => row.key)).toEqual([
      `live:${botHostKey('local', 'bot-a')}:run:r-uncovered`
    ])
  })
})
