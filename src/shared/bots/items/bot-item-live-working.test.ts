import { describe, expect, it } from 'vitest'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../agent-status/contracts/agent-status-freshness'
import type { OrchestrationSessionWorker } from '../../orchestration-session-workers'
import { botOthersWorkScope } from '../sharing/bot-others-work'
import type { BotActivity, BotWorkerRow } from '../work/bot-activity-model'
import { makeTestBotItem } from './bot-item.test-fixture'
import {
  botLiveWorkingExtraChatCount,
  collectBotHeaderLiveWorkingRows,
  collectBotLiveWorkingRows,
  filterBotLiveWorkingRowsByQuery,
  mergeBotLiveWorkingRows,
  type BotLiveSessionStatus,
  type BotLiveWorkingInput
} from './bot-item-live-working'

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

function makeWorker(
  dispatchId: string,
  overrides: Partial<BotWorkerRow> = {},
  workerOverrides: Partial<OrchestrationSessionWorker> = {}
): BotWorkerRow {
  const worker: OrchestrationSessionWorker = {
    dispatchId,
    taskId: `task-${dispatchId}`,
    runId: `run-${dispatchId}`,
    title: `Worker ${dispatchId}`,
    agent: 'claude',
    state: 'working',
    activity: 'working',
    liveness: 'live',
    host: 'local',
    worktreeId: 'wt-1',
    paneKey: `pane-${dispatchId}`,
    chatSessionId: null,
    startedAt: NOW - 20_000,
    settledAt: null,
    ...workerOverrides
  }
  return {
    kind: 'worker',
    key: `worker:${dispatchId}`,
    dispatchId,
    title: worker.title,
    dot: 'working',
    origin: { kind: 'chat' },
    paneKey: worker.paneKey,
    workspaceId: worker.worktreeId,
    at: worker.startedAt,
    worker,
    ...overrides
  }
}

describe('collectBotLiveWorkingRows', () => {
  it('shows live Home Chat, Side Chat, worker, automation run, and thread when no working item exists', () => {
    const bot = makeBot('bot-a')
    const rows = collectBotLiveWorkingRows({
      bot,
      workingItems: [
        // Non-working items on the same chats must NOT hide live running work.
        makeTestBotItem(1, {
          owner: { botId: 'bot-a', name: 'Ops Bot' },
          status: 'done',
          chat: { id: 'bot-a-home', kind: 'home', title: 'Home Chat' }
        }),
        makeTestBotItem(2, {
          owner: { botId: 'bot-a', name: 'Ops Bot' },
          status: 'planned',
          chat: { id: 'side-1', kind: 'chat', title: 'Investigate CI' }
        })
      ],
      activity: {
        workers: [makeWorker('disp-1', { title: 'Fix Windows build' })],
        inProgress: [
          {
            kind: 'run',
            key: 'run:r-1',
            automationId: 'auto-1',
            automationName: 'Daily PR check',
            runId: 'r-1',
            status: 'dispatched',
            sessionId: 'sess-auto-1',
            dot: 'working',
            at: NOW - 30_000
          },
          {
            kind: 'thread',
            key: 'thread:thr-1',
            title: 'Slack outage triage',
            source: 'slack',
            dot: 'working',
            sessionId: 'thr-1',
            at: NOW - 10_000
          }
        ]
      },
      sessions: [
        {
          sessionId: 'bot-a-home',
          isHomeChat: true,
          status: makeStatus({ turnStartedAt: NOW - 5_000 })
        },
        {
          sessionId: 'side-1',
          title: 'Investigate CI',
          status: makeStatus({ turnStartedAt: NOW - 12_000, agentType: 'antigravity' })
        },
        // Same session as the automation run: must deduplicate into one row (the run row).
        {
          sessionId: 'sess-auto-1',
          title: 'Daily PR check',
          status: makeStatus({ turnStartedAt: NOW - 30_000 })
        }
      ],
      now: NOW
    })

    expect(rows.map((row) => [row.key, row.kind, row.title, row.agent])).toEqual([
      ['live:bot-a:chat:bot-a-home', 'chat', '', 'codex'],
      ['live:bot-a:thread:thr-1', 'thread', 'Slack outage triage', 'codex'],
      ['live:bot-a:chat:side-1', 'chat', 'Investigate CI', 'antigravity'],
      ['live:bot-a:worker:disp-1', 'worker', 'Fix Windows build', 'claude'],
      ['live:bot-a:run:r-1', 'run', 'Daily PR check', 'codex']
    ])
    expect(rows[0]?.isHomeChat).toBe(true)
    expect(rows[0]?.target).toEqual({
      kind: 'home-chat',
      botId: 'bot-a',
      sessionId: 'bot-a-home'
    })
    expect(rows[2]?.target).toEqual({ kind: 'session', botId: 'bot-a', sessionId: 'side-1' })
  })

  it('deduplicates workers, chats, Home Chat (/clear + madeBy), and automations by stable IDs only', () => {
    const bot = makeBot('bot-a', { chatSessionId: 'home-after-clear' })
    const rows = collectBotLiveWorkingRows({
      bot,
      workingItems: [
        // Matches worker by dispatch ref
        makeTestBotItem(10, {
          owner: { botId: 'bot-a', name: 'Ops Bot' },
          title: 'Completely unrelated item title A',
          status: 'working',
          chat: { id: 'other-chat', kind: 'chat', title: 'Other' },
          links: [
            {
              kind: 'dispatch',
              ref: 'disp-old',
              latest: 'disp-latest',
              title: null,
              state: 'working',
              host: null,
              startedAt: null,
              settledAt: null,
              report: null,
              pr: null
            }
          ]
        }),
        // Matches worker by (botId, chatSessionId)
        makeTestBotItem(11, {
          owner: { botId: 'bot-a', name: 'Ops Bot' },
          title: 'Completely unrelated item title B',
          status: 'working',
          chat: { id: 'worker-chat-2', kind: 'chat', title: 'Worker chat' }
        }),
        // Matches Home Chat via chat.kind === 'home' (even after /clear) AND madeBy.chatId
        makeTestBotItem(12, {
          owner: { botId: 'bot-a', name: 'Ops Bot' },
          title: 'Completely unrelated item title C',
          status: 'working',
          chat: { id: 'home-before-clear', kind: 'home', title: 'Home Chat' },
          madeBy: { botId: 'bot-a', name: 'Ops Bot', chatId: 'group-seat-a' }
        }),
        // Matches side chat by (botId, sessionId)
        makeTestBotItem(13, {
          owner: { botId: 'bot-a', name: 'Ops Bot' },
          title: 'Different title',
          status: 'working',
          chat: { id: 'side-covered', kind: 'chat', title: 'Side' }
        }),
        // Matches automation by automation link ref (and must also suppress its session)
        makeTestBotItem(14, {
          owner: { botId: 'bot-a', name: 'Ops Bot' },
          title: 'Automation item',
          status: 'working',
          chat: { id: 'unrelated-chat', kind: 'chat', title: 'Chat' },
          links: [{ kind: 'automation', ref: 'auto-linked', name: 'Nightly', active: true }]
        }),
        // Matches automation by sessionId
        makeTestBotItem(15, {
          owner: { botId: 'bot-a', name: 'Ops Bot' },
          title: 'Automation session item',
          status: 'working',
          chat: { id: 'auto-sess-2', kind: 'automation', title: 'Run 2' }
        }),
        // Same title as side-uncovered, different chat id: must NOT deduplicate by title!
        makeTestBotItem(16, {
          owner: { botId: 'bot-a', name: 'Ops Bot' },
          title: 'Exact Same Title',
          status: 'working',
          chat: { id: 'some-other-session', kind: 'chat', title: 'Exact Same Title' }
        })
      ],
      activity: {
        workers: [
          makeWorker('disp-latest', { title: 'Follow-up worker' }, { chatSessionId: 'w-chat-1' }),
          makeWorker(
            'disp-chat-match',
            { title: 'Chat worker' },
            { chatSessionId: 'worker-chat-2' }
          )
        ],
        inProgress: [
          {
            kind: 'run',
            key: 'run:r-linked',
            automationId: 'auto-linked',
            automationName: 'Nightly',
            runId: 'r-linked',
            status: 'dispatched',
            sessionId: 'auto-linked-session',
            dot: 'working',
            at: NOW - 10_000
          },
          {
            kind: 'run',
            key: 'run:r-sess',
            automationId: 'auto-other',
            automationName: 'Run 2',
            runId: 'r-sess',
            status: 'dispatched',
            sessionId: 'auto-sess-2',
            dot: 'working',
            at: NOW - 10_000
          }
        ]
      },
      sessions: [
        { sessionId: 'home-after-clear', isHomeChat: true, status: makeStatus() },
        { sessionId: 'group-seat-a', title: 'Team room', status: makeStatus() },
        { sessionId: 'side-covered', title: 'Side', status: makeStatus() },
        { sessionId: 'w-chat-1', title: 'Follow-up worker', status: makeStatus() },
        { sessionId: 'auto-linked-session', title: 'Nightly', status: makeStatus() },
        { sessionId: 'side-uncovered', title: 'Exact Same Title', status: makeStatus() }
      ],
      now: NOW
    })

    expect(rows.map((row) => row.key)).toEqual(['live:bot-a:chat:side-uncovered'])
  })

  it('excludes waiting-on-owner, ended, stale, interrupted, stopped, and waitsOnBackground entries', () => {
    const bot = makeBot('bot-a')
    const rows = collectBotLiveWorkingRows({
      bot,
      workingItems: [],
      activity: {
        workers: [
          makeWorker('w-perm', { dot: 'permission' }, { activity: 'blocked' }),
          makeWorker('w-blocked', { dot: 'blocked' }, { activity: 'blocked' }),
          makeWorker('w-waiting', { dot: 'waiting' }, { activity: 'waiting' }),
          makeWorker('w-idle', { dot: 'idle' }, { activity: 'done' }),
          makeWorker('w-done', { dot: 'done' }, { state: 'completed' }),
          makeWorker('w-failed', { dot: 'failed' }, { state: 'failed' }),
          makeWorker('w-stopped', { dot: 'interrupted' }, { state: 'stopped' }),
          makeWorker(
            'w-bg',
            { dot: 'working' },
            { backgroundWait: { since: NOW - 1000, commands: ['npm test'] } }
          ),
          makeWorker('w-ask', { dot: 'working' }, { pendingQuestion: true })
        ],
        inProgress: [
          {
            kind: 'run',
            key: 'run:r-wait',
            automationId: 'a1',
            automationName: 'Waiting run',
            runId: 'r-wait',
            status: 'dispatched',
            sessionId: 's-run-wait',
            dot: 'waiting',
            at: NOW - 5_000
          },
          {
            kind: 'run',
            key: 'run:r-done',
            automationId: 'a2',
            automationName: 'Finished run',
            runId: 'r-done',
            status: 'completed',
            sessionId: 's-run-done',
            dot: 'done',
            at: NOW - 5_000
          },
          {
            kind: 'thread',
            key: 'thread:t-blocked',
            title: 'Needs approval',
            source: 'slack',
            dot: 'blocked',
            sessionId: 't-blocked',
            at: NOW - 5_000
          }
        ]
      },
      sessions: [
        { sessionId: 's-blocked', title: 'Blocked', status: makeStatus({ state: 'blocked' }) },
        { sessionId: 's-waiting', title: 'Waiting', status: makeStatus({ state: 'waiting' }) },
        { sessionId: 's-done', title: 'Done', status: makeStatus({ state: 'done' }) },
        {
          sessionId: 's-interrupted',
          title: 'Interrupted',
          status: makeStatus({ interrupted: true })
        },
        {
          sessionId: 's-boundary',
          title: 'Cleared',
          status: makeStatus({ sessionBoundary: true })
        },
        { sessionId: 's-command', title: 'Compact', status: makeStatus({ commandOnly: true }) },
        {
          sessionId: 's-stale',
          title: 'Stale',
          status: makeStatus({ updatedAt: NOW - AGENT_STATUS_STALE_AFTER_MS - 1_000 })
        },
        {
          sessionId: 's-unconfirmed',
          title: 'Hydrated',
          status: makeStatus({ restoredUnconfirmed: true })
        },
        {
          sessionId: 's-bg-tree',
          title: 'Waiting on bg',
          waitsOnBackground: true,
          status: makeStatus()
        },
        {
          sessionId: 's-bg-monitoring',
          title: 'Monitoring bg shell',
          status: makeStatus({
            workingMode: 'monitoring',
            mainAgent: { state: 'done', stateStartedAt: NOW - 2_000 }
          })
        },
        {
          sessionId: 's-closed',
          title: 'Closed chat',
          closed: true,
          status: makeStatus()
        }
      ],
      now: NOW
    })

    expect(rows).toEqual([])
  })

  it('keeps multi-member group chats isolated so one member working item never suppresses another member', () => {
    const botA = makeBot('bot-a', { name: 'Bot A' })
    const botB = makeBot('bot-b', { name: 'Bot B' })
    const groupChatIds = ['bot-group-member-a', 'bot-group-member-b']

    const rows = mergeBotLiveWorkingRows([
      {
        bot: botA,
        workingItems: [
          makeTestBotItem(1, {
            owner: { botId: 'bot-a', name: 'Bot A' },
            status: 'working',
            title: 'Deploy check',
            chat: { id: 'bot-group-member-a', kind: 'chat', title: 'Release Room' }
          })
        ],
        activity: EMPTY_ACTIVITY,
        sessions: [
          {
            sessionId: 'bot-group-member-a',
            groupRoom: { groupId: 'grp-1', roomLabel: 'Release Room' },
            status: makeStatus({ turnStartedAt: NOW - 10_000 })
          },
          // Home chat is outside group scope when chatIds is restricted to the group
          {
            sessionId: 'bot-a-home',
            isHomeChat: true,
            status: makeStatus({ turnStartedAt: NOW - 5_000 })
          }
        ],
        chatIds: groupChatIds,
        now: NOW
      },
      {
        bot: botB,
        workingItems: [],
        activity: EMPTY_ACTIVITY,
        sessions: [
          {
            sessionId: 'bot-group-member-b',
            groupRoom: { groupId: 'grp-1', roomLabel: 'Release Room' },
            status: makeStatus({ turnStartedAt: NOW - 8_000, agentType: 'claude' })
          }
        ],
        chatIds: groupChatIds,
        now: NOW
      }
    ])

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      key: 'live:bot-b:chat:bot-group-member-b',
      botId: 'bot-b',
      botName: 'Bot B',
      agent: 'claude',
      title: 'Release Room',
      sessionId: 'bot-group-member-b',
      target: {
        kind: 'group-room',
        botId: 'bot-b',
        sessionId: 'bot-group-member-b',
        groupId: 'grp-1'
      }
    })
  })

  it('respects others work scope and search query filtering', () => {
    const bot = makeBot('bot-a')
    const others = botOthersWorkScope({
      chatIds: ['teammate-chat'],
      paneKeys: [],
      dispatchIds: ['teammate-disp'],
      workspaces: [],
      automationIds: []
    })

    const rows = collectBotLiveWorkingRows({
      bot,
      workingItems: [],
      activity: {
        workers: [
          makeWorker('teammate-disp', { title: 'Teammate worker' }),
          makeWorker('own-disp', { title: 'Audit release pipeline' })
        ],
        inProgress: []
      },
      sessions: [
        { sessionId: 'teammate-chat', title: 'Teammate chat', status: makeStatus() },
        { sessionId: 'own-side', title: 'Fix Windows live status', status: makeStatus() }
      ],
      others,
      now: NOW
    })

    expect(rows.map((row) => row.key)).toEqual([
      'live:bot-a:chat:own-side',
      'live:bot-a:worker:own-disp'
    ])

    const filtered = filterBotLiveWorkingRowsByQuery(rows, 'windows', (row) => row.title)
    expect(filtered?.rows.map((row) => row.key)).toEqual(['live:bot-a:chat:own-side'])
    expect(filtered?.matches.get('live:bot-a:chat:own-side')).toEqual([{ start: 4, end: 11 }])
  })

  it('counts side chats and /clear Home Chat successors for the header without double-counting Home Chat or breaking under list filters', () => {
    const bot = makeBot('bot-a', { chatSessionId: 'bot-a-home' })

    // Normal Home Chat + live side chat + live worker: Home Chat and worker are already in `now.working`,
    // so only the live side chat adds (+1).
    const normalHomeRows = collectBotLiveWorkingRows({
      bot,
      workingItems: [],
      activity: {
        workers: [makeWorker('disp-1', { title: 'Active worker' })],
        inProgress: []
      },
      sessions: [
        { sessionId: 'bot-a-home', isHomeChat: true, status: makeStatus() },
        { sessionId: 'side-1', title: 'Side chat', status: makeStatus() }
      ],
      chatIds: null,
      now: NOW
    })
    expect(botLiveWorkingExtraChatCount(normalHomeRows, bot.chatSessionId)).toBe(1)

    // After `/clear`, Home Chat runs in a successor session (`sessionId !== bot.chatSessionId`)
    // that `useBotNow` misses, so both the cleared Home Chat and side chat count (+2).
    const clearedHomeRows = collectBotLiveWorkingRows({
      bot,
      workingItems: [],
      activity: EMPTY_ACTIVITY,
      sessions: [
        {
          sessionId: 'bot-a-home-cleared',
          chatId: 'bot-a-home',
          isHomeChat: true,
          status: makeStatus()
        },
        { sessionId: 'side-1', title: 'Side chat', status: makeStatus() }
      ],
      chatIds: null,
      now: NOW
    })
    expect(botLiveWorkingExtraChatCount(clearedHomeRows, bot.chatSessionId)).toBe(2)

    // When a list chat filter excludes `side-1`, the list rows drop to 0 while the unfiltered
    // header calculation still counts `side-1` (+1) and keeps working-item deduplication intact.
    const sideOnlySessions = [{ sessionId: 'side-1', title: 'Side chat', status: makeStatus() }]
    const listFilteredRows = collectBotLiveWorkingRows({
      bot,
      workingItems: [],
      activity: EMPTY_ACTIVITY,
      sessions: sideOnlySessions,
      chatIds: ['other-chat'],
      now: NOW
    })
    const headerUnfilteredRows = collectBotLiveWorkingRows({
      bot,
      workingItems: [],
      activity: EMPTY_ACTIVITY,
      sessions: sideOnlySessions,
      chatIds: null,
      now: NOW
    })
    const headerDedupedRows = collectBotLiveWorkingRows({
      bot,
      workingItems: [
        makeTestBotItem(9, {
          owner: { botId: 'bot-a', name: 'Bot A' },
          status: 'working',
          chat: { id: 'side-1', kind: 'chat', title: 'Side chat' }
        })
      ],
      activity: EMPTY_ACTIVITY,
      sessions: sideOnlySessions,
      chatIds: null,
      now: NOW
    })

    expect(listFilteredRows).toEqual([])
    expect(botLiveWorkingExtraChatCount(headerUnfilteredRows, bot.chatSessionId)).toBe(1)
    expect(botLiveWorkingExtraChatCount(headerDedupedRows, bot.chatSessionId)).toBe(0)
  })

  it('does not overcount an out-of-filter working-item side chat on cold open before unfiltered items arrive', () => {
    const bot = makeBot('bot-a', { chatSessionId: 'bot-a-home' })
    const outOfFilterWorkingItem = makeTestBotItem(12, {
      owner: { botId: 'bot-a', name: 'Bot A' },
      status: 'working',
      chat: { id: 'side-outside', kind: 'chat', title: 'Outside filter chat' }
    })
    const sessions = [
      { sessionId: 'side-outside', title: 'Outside filter chat', status: makeStatus() }
    ]

    // Cold open with a chat filter (`chat-inside`): scoped read landed with 0 working items while
    // unfiltered `allItems` is still null -> header must not fall back to scoped items and overcount.
    const beforeUnfilteredArrives = collectBotHeaderLiveWorkingRows({
      bot,
      unfilteredWorkingItems: null,
      activity: EMPTY_ACTIVITY,
      sessions,
      now: NOW
    })
    expect(botLiveWorkingExtraChatCount(beforeUnfilteredArrives, bot.chatSessionId)).toBe(0)

    // Once unfiltered items arrive with `outOfFilterWorkingItem`, deduplication keeps the count at 0.
    const afterUnfilteredArrives = collectBotHeaderLiveWorkingRows({
      bot,
      unfilteredWorkingItems: [outOfFilterWorkingItem],
      activity: EMPTY_ACTIVITY,
      sessions,
      now: NOW
    })
    expect(botLiveWorkingExtraChatCount(afterUnfilteredArrives, bot.chatSessionId)).toBe(0)
  })

  it('dedupes snoozed and stale items that still have status=working across list and header', () => {
    const bot = makeBot('bot-a', { chatSessionId: 'bot-a-home' })
    const snoozedWorking = makeTestBotItem(21, {
      owner: { botId: 'bot-a', name: 'Bot A' },
      status: 'working',
      snoozedUntil: NOW + 3_600_000,
      chat: { id: 'side-snoozed', kind: 'chat', title: 'Snoozed working chat' }
    })
    const staleWorking = makeTestBotItem(22, {
      owner: { botId: 'bot-a', name: 'Bot A' },
      status: 'working',
      lastActivityAt: NOW - 30 * 86_400_000,
      chat: { id: 'side-stale', kind: 'chat', title: 'Stale working chat' }
    })
    const sessions = [
      { sessionId: 'side-snoozed', title: 'Snoozed working chat', status: makeStatus() },
      { sessionId: 'side-stale', title: 'Stale working chat', status: makeStatus() }
    ]

    const listRows = collectBotLiveWorkingRows({
      bot,
      workingItems: [snoozedWorking, staleWorking],
      activity: EMPTY_ACTIVITY,
      sessions,
      chatIds: null,
      now: NOW
    })
    const headerRows = collectBotHeaderLiveWorkingRows({
      bot,
      unfilteredWorkingItems: [snoozedWorking, staleWorking],
      activity: EMPTY_ACTIVITY,
      sessions,
      now: NOW
    })

    expect(listRows).toEqual([])
    expect(headerRows).toEqual([])
    expect(botLiveWorkingExtraChatCount(headerRows, bot.chatSessionId)).toBe(0)
  })
})
