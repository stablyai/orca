import { describe, expect, it } from 'vitest'
import { botWorkspaceHostKey } from '../workspaces/bot-workspace-chats'
import {
  botChatEffectiveLive,
  botChatStoppedWorkers,
  botChatTreeWorkerHostKey
} from './bot-chat-live'
import {
  botOwnChatTree,
  chatFoldCounts,
  chatIsGoing,
  chatRunningCount,
  orderBotChats,
  type BotChatTreeChat,
  type BotChatTreeWorker
} from './bot-chat-tree'
import { BotChatTreeReadSchema } from './bot-chat-tree-schema'

function worker(
  key: string,
  state: BotChatTreeWorker['state'],
  extra: Partial<BotChatTreeWorker> = {}
): BotChatTreeWorker {
  return {
    key,
    title: key,
    state,
    startedAt: 10,
    ...extra
  }
}

function chat(chatId: string, extra: Partial<BotChatTreeChat> = {}): BotChatTreeChat {
  return {
    chatId,
    title: chatId,
    origin: 'side',
    live: 'idle',
    lastActiveAt: 100,
    unread: false,
    closed: false,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0,
    ...extra
  }
}

describe('botChatEffectiveLive', () => {
  it('is working while an idle parent chat has a running worker, and returns to idle once finished or resting', () => {
    const runningWorker = worker('w1', 'running')
    const withRunning = chat('c1', {
      live: 'idle',
      running: [runningWorker],
      runningTotal: 1
    })
    expect(botChatEffectiveLive(withRunning)).toBe('working')

    expect(
      botChatEffectiveLive(
        chat('c1', {
          live: 'idle',
          finished: [worker('w1', 'done', { settledAt: 20 })],
          finishedTotal: 1
        })
      )
    ).toBe('idle')

    expect(
      botChatEffectiveLive(
        chat('c1', {
          live: 'idle',
          finished: [worker('w1', 'failed', { settledAt: 20 })],
          finishedTotal: 1,
          failedTotal: 1
        })
      )
    ).toBe('idle')

    expect(
      botChatEffectiveLive(
        chat('c1', {
          running: [worker('w1', 'running', { idle: true })],
          runningTotal: 1
        })
      )
    ).toBe('idle')

    expect(
      botChatEffectiveLive(
        chat('c1', {
          running: [worker('w1', 'running', { waitsOnBackground: true })],
          runningTotal: 1
        })
      )
    ).toBe('idle')
  })

  it('orders priority as needs-you > working > stopped > idle, including itemNeedsYou', () => {
    expect(botChatEffectiveLive(chat('c1', { itemNeedsYou: true }), true)).toBe('needs-you')
    expect(
      botChatEffectiveLive(
        chat('c1', {
          live: 'replying',
          itemNeedsYou: true,
          running: [worker('w1', 'running')],
          runningTotal: 1
        }),
        true
      )
    ).toBe('needs-you')
    expect(
      botChatEffectiveLive(
        chat('c1', {
          live: 'idle',
          running: [worker('w1', 'running'), worker('w2', 'needs-you')],
          runningTotal: 2
        }),
        true
      )
    ).toBe('needs-you')

    expect(
      botChatEffectiveLive(
        chat('c1', {
          live: 'idle',
          running: [worker('w1', 'running')],
          runningTotal: 1
        }),
        true
      )
    ).toBe('working')
    expect(botChatEffectiveLive(chat('c1', { live: 'idle' }), true)).toBe('stopped')
    expect(botChatEffectiveLive(chat('c1', { live: 'idle' }), false)).toBe('idle')
  })

  it('isolates usage-limit stops by host-qualified workspace key across local and remote hosts', () => {
    const localStopped = new Set([botWorkspaceHostKey('local', 'wt-shared')])
    const localWorkerChat = chat('c-local', {
      running: [worker('w1', 'running', { worktreeId: 'wt-shared' })],
      runningTotal: 1
    })
    const remoteTwinChat = chat('c-remote', {
      running: [worker('w2', 'running', { worktreeId: 'wt-shared', hostId: 'runtime:env-1' })],
      runningTotal: 1
    })
    const unnamedRemoteChat = chat('c-unnamed', {
      running: [worker('w3', 'running', { worktreeId: 'wt-shared', host: 'remote' })],
      runningTotal: 1
    })

    // Local worker matches local stop -> stopped, not running.
    expect(chatRunningCount(localWorkerChat, localStopped)).toBe(0)
    expect(chatFoldCounts(localWorkerChat, localStopped)).toBeNull()
    expect(
      botChatEffectiveLive(localWorkerChat, { chatStopped: false, stoppedWorktrees: localStopped })
    ).toBe('stopped')

    // Same-ID worktree on another host must NOT be treated as stopped.
    expect(botChatTreeWorkerHostKey(remoteTwinChat.running[0]!, 'local')).toBe(
      botWorkspaceHostKey('runtime:env-1', 'wt-shared')
    )
    expect(botChatStoppedWorkers(remoteTwinChat, localStopped, 'local')).toEqual([])
    expect(chatRunningCount(remoteTwinChat, localStopped, 'local')).toBe(1)
    expect(
      botChatEffectiveLive(remoteTwinChat, {
        chatStopped: false,
        stoppedWorktrees: localStopped,
        botHostId: 'local'
      })
    ).toBe('working')

    // Remote worker without hostId is never matched to the bot's local host stop.
    expect(botChatTreeWorkerHostKey(unnamedRemoteChat.running[0]!, 'local')).toBeNull()
    expect(
      botChatEffectiveLive(unnamedRemoteChat, {
        chatStopped: false,
        stoppedWorktrees: localStopped,
        botHostId: 'local'
      })
    ).toBe('working')

    // Remote bot maps its own-host workers (hostId absent or 'local') onto its botHostId.
    const env1Stopped = new Set([botWorkspaceHostKey('runtime:env-1', 'wt-shared')])
    const env1OwnWorkerChat = chat('c-env1-own', {
      running: [worker('w4', 'running', { worktreeId: 'wt-shared' })],
      runningTotal: 1
    })
    const env2FederatedChat = chat('c-env2', {
      running: [worker('w5', 'running', { worktreeId: 'wt-shared', hostId: 'runtime:env-2' })],
      runningTotal: 1
    })
    expect(chatRunningCount(env1OwnWorkerChat, env1Stopped, 'runtime:env-1')).toBe(0)
    expect(
      botChatEffectiveLive(env1OwnWorkerChat, {
        chatStopped: false,
        stoppedWorktrees: env1Stopped,
        botHostId: 'runtime:env-1'
      })
    ).toBe('stopped')
    expect(chatRunningCount(env2FederatedChat, env1Stopped, 'runtime:env-1')).toBe(1)
    expect(
      botChatEffectiveLive(env2FederatedChat, {
        chatStopped: false,
        stoppedWorktrees: env1Stopped,
        botHostId: 'runtime:env-1'
      })
    ).toBe('working')

    // A worker asking the owner still takes priority over usage-limit stop.
    const needsYouInStopped = chat('c-ask', {
      running: [worker('w6', 'needs-you', { worktreeId: 'wt-shared' })],
      runningTotal: 1
    })
    expect(
      botChatEffectiveLive(needsYouInStopped, {
        chatStopped: false,
        stoppedWorktrees: localStopped,
        botHostId: 'local'
      })
    ).toBe('needs-you')
  })

  it('ranks itemNeedsYou chats as waiting on owner and preserves itemNeedsYou and wake fields through schema parse and room merge', () => {
    const home = chat('home', { origin: 'home', lastActiveAt: 10 })
    const idleNewer = chat('idle-newer', { lastActiveAt: 500 })
    const replying = chat('replying', { live: 'replying', lastActiveAt: 400 })
    const itemAsk = chat('item-ask', { itemNeedsYou: true, lastActiveAt: 50 })

    expect(chatIsGoing(itemAsk)).toBe(true)
    expect(chatIsGoing(idleNewer)).toBe(false)
    expect(orderBotChats([idleNewer, replying, itemAsk, home]).map((c) => c.chatId)).toEqual([
      'home',
      'item-ask',
      'replying',
      'idle-newer'
    ])

    const parsed = BotChatTreeReadSchema.parse({
      chats: [itemAsk, { ...idleNewer, itemNeedsYou: 'invalid' }],
      workspaceChats: {},
      itemNeedsYouWakeAt: 61_000,
      itemNeedsYouWakeInMs: 60_000
    })
    expect(parsed.chats).toHaveLength(2)
    expect(parsed.chats[0]?.itemNeedsYou).toBe(true)
    expect(parsed.chats[1]?.itemNeedsYou).toBeUndefined()
    expect(parsed.itemNeedsYouWakeAt).toBe(61_000)
    expect(parsed.itemNeedsYouWakeInMs).toBe(60_000)

    const salvagedWake = BotChatTreeReadSchema.parse({
      chats: [idleNewer],
      workspaceChats: {},
      itemNeedsYouWakeAt: 'invalid',
      itemNeedsYouWakeInMs: 'invalid'
    })
    expect(salvagedWake.chats).toHaveLength(1)
    expect(salvagedWake.itemNeedsYouWakeAt).toBeUndefined()
    expect(salvagedWake.itemNeedsYouWakeInMs).toBeUndefined()

    const merged = botOwnChatTree({
      chats: [home, chat('bot-group-member-g1', { itemNeedsYou: true })],
      workspaceChats: {}
    })
    expect(merged.chats).toHaveLength(1)
    expect(merged.chats[0]?.itemNeedsYou).toBe(true)
  })
})
