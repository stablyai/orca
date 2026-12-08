import { describe, expect, it } from 'vitest'
import {
  BOT_SHOW_ALL_WORKERS_MAX,
  botShowAllWorkersKey,
  normalizeBotShowAllWorkers,
  withBotShowAllWorkers,
  type BotChatTreeChat
} from './bot-chat-tree'
import { buildBotSidebarTree } from './bot-sidebar-tree'

const chat: BotChatTreeChat = {
  chatId: 'chat',
  title: 'chat',
  origin: 'side',
  live: 'idle',
  lastActiveAt: 1,
  unread: false,
  closed: false,
  tab: true,
  running: [],
  runningTotal: 0,
  finished: [],
  finishedTotal: 0,
  failedTotal: 0
}

/** A chat's finished workspaces under it after `steps` "Show more" steps (two show, then 8 a step). */
function workers(
  count: number,
  steps = 0,
  activeLineId: string | null = null,
  showAllWorkers?: boolean
) {
  const workspaces = Array.from({ length: count }, (_, i) => ({ id: `w${i}` }))
  const view = buildBotSidebarTree({
    chats: [chat],
    workspaces,
    workspaceChats: Object.fromEntries(workspaces.map((line) => [line.id, 'chat'])),
    foldOf: () => 'open',
    stepsOf: () => steps,
    showAllWorkers,
    activeLineId
  }).chats[0]
  return { lines: view.lines.length, paging: view.paging, steps: view.steps }
}

describe("a chat's workers in the sidebar", () => {
  it('names the lines its next step adds', () => {
    expect(workers(3)).toEqual({ lines: 3, paging: null, steps: 0 })
    expect(workers(4)).toEqual({ lines: 2, paging: { count: 2 }, steps: 0 })
    expect(workers(10)).toEqual({ lines: 2, paging: { count: 8 }, steps: 0 })
    // A step that would leave one line hidden shows it too.
    expect(workers(11)).toEqual({ lines: 2, paging: { count: 9 }, steps: 0 })
    expect(workers(11, 1)).toEqual({ lines: 11, paging: null, steps: 1 })
    expect(workers(12)).toEqual({ lines: 2, paging: { count: 8 }, steps: 0 })
    // The open line kept past the cap already shows, so the step adds one fewer.
    expect(workers(12, 0, 'w8')).toEqual({ lines: 3, paging: { count: 7 }, steps: 0 })
    expect(workers(12, 1, 'w8')).toEqual({ lines: 10, paging: { count: 2 }, steps: 1 })
  })

  it('shows every worker without paging or stale steps when showAllWorkers is enabled', () => {
    const liveChat: BotChatTreeChat = {
      ...chat,
      running: [
        {
          key: 'w20',
          title: 'w20',
          state: 'needs-you',
          startedAt: 1,
          worktreeId: 'w20'
        },
        {
          key: 'w15',
          title: 'w15',
          state: 'running',
          startedAt: 1,
          worktreeId: 'w15'
        }
      ],
      runningTotal: 2
    }
    const initialWorkspaces = Array.from({ length: 24 }, (_, i) => ({ id: `w${i}` }))
    const initialView = buildBotSidebarTree({
      chats: [liveChat],
      workspaces: initialWorkspaces,
      workspaceChats: Object.fromEntries(initialWorkspaces.map((line) => [line.id, 'chat'])),
      foldOf: () => 'open',
      stepsOf: () => 2,
      showAllWorkers: true,
      activeLineId: null
    }).chats[0]

    expect(initialView.lines).toHaveLength(24)
    expect(initialView.lines.slice(0, 2).map((line) => line.id)).toEqual(['w20', 'w15'])
    expect(initialView.paging).toBeNull()
    expect(initialView.steps).toBe(0)

    const withAddedWorkers = [...initialWorkspaces, { id: 'w24' }, { id: 'w25' }]
    const updatedView = buildBotSidebarTree({
      chats: [liveChat],
      workspaces: withAddedWorkers,
      workspaceChats: Object.fromEntries(withAddedWorkers.map((line) => [line.id, 'chat'])),
      foldOf: () => 'open',
      stepsOf: () => 3,
      showAllWorkers: true,
      activeLineId: null
    }).chats[0]

    expect(updatedView.lines).toHaveLength(26)
    expect(updatedView.paging).toBeNull()
    expect(updatedView.steps).toBe(0)

    expect(workers(24, 0, null, false)).toEqual({ lines: 2, paging: { count: 8 }, steps: 0 })
  })
})

describe('botShowAllWorkers persistence helpers', () => {
  it('isolates keys per host and bot, prunes disabled entries, and caps newest-last', () => {
    const localBot = botShowAllWorkersKey('local', 'bot-1')
    const remoteBot = botShowAllWorkersKey('runtime:remote-1', 'bot-1')
    expect(localBot).toBe('local\u0000bot-1')
    expect(localBot).not.toBe(remoteBot)

    const enabled = withBotShowAllWorkers({ stale: false }, localBot, true)
    expect(enabled).toEqual({ [localBot]: true })

    const both = withBotShowAllWorkers(enabled, remoteBot, true)
    expect(both).toEqual({ [localBot]: true, [remoteBot]: true })

    const afterDisable = withBotShowAllWorkers(both, localBot, false)
    expect(afterDisable).toEqual({ [remoteBot]: true })
    expect(Object.hasOwn(afterDisable, localBot)).toBe(false)

    let capped: Record<string, boolean> = {}
    for (let i = 0; i < BOT_SHOW_ALL_WORKERS_MAX + 5; i++) {
      capped = withBotShowAllWorkers(capped, botShowAllWorkersKey('local', `bot-${i}`), true)
    }
    const keys = Object.keys(capped)
    expect(keys).toHaveLength(BOT_SHOW_ALL_WORKERS_MAX)
    expect(keys[0]).toBe(botShowAllWorkersKey('local', 'bot-5'))
    expect(keys.at(-1)).toBe(botShowAllWorkersKey('local', `bot-${BOT_SHOW_ALL_WORKERS_MAX + 4}`))
  })

  it('normalizes persisted records by keeping only true values up to the max cap', () => {
    expect(normalizeBotShowAllWorkers(null)).toEqual({})
    expect(normalizeBotShowAllWorkers('invalid')).toEqual({})
    expect(normalizeBotShowAllWorkers([true])).toEqual({})

    const keep = botShowAllWorkersKey('local', 'bot-1')
    expect(
      normalizeBotShowAllWorkers({
        [keep]: true,
        [botShowAllWorkersKey('local', 'bot-2')]: false,
        [botShowAllWorkersKey('local', 'bot-3')]: 'true',
        [botShowAllWorkersKey('local', 'bot-4')]: 1
      })
    ).toEqual({ [keep]: true })

    const oversized = Object.fromEntries(
      Array.from({ length: BOT_SHOW_ALL_WORKERS_MAX + 3 }, (_, i) => [
        botShowAllWorkersKey('local', `bot-${i}`),
        true
      ])
    )
    const normalized = normalizeBotShowAllWorkers(oversized)
    const keys = Object.keys(normalized)
    expect(keys).toHaveLength(BOT_SHOW_ALL_WORKERS_MAX)
    expect(keys[0]).toBe(botShowAllWorkersKey('local', 'bot-3'))
    expect(keys.at(-1)).toBe(botShowAllWorkersKey('local', `bot-${BOT_SHOW_ALL_WORKERS_MAX + 2}`))
  })
})
