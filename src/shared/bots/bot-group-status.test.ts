import { expect, it } from 'vitest'
import { chatPaneKey } from '../agent-session/view/chat-pane-address'
import type { AgentStatusEntry } from '../agent-status/contracts/agent-status-types'
import { botOthersWorkScope } from './bot-others-work'
import {
  botGroupMemberActivityFlags,
  botGroupMemberChats,
  rankBotHomeStatusWithGroupEntries
} from './bot-group-status'

const NOW = 1_000_000_000

function entry(
  paneKey: string,
  state: AgentStatusEntry['state'],
  overrides: Partial<AgentStatusEntry> = {}
): AgentStatusEntry {
  return {
    paneKey,
    tabId: `tab-${paneKey}`,
    worktreeId: 'folder:group-1',
    state,
    prompt: '',
    terminalTitle: '',
    updatedAt: NOW - 1_000,
    stateStartedAt: NOW - 1_000,
    stateHistory: [],
    ...overrides
  }
}

const GROUPS = [
  {
    id: 'group-1',
    name: 'Release Crew',
    members: [
      { botId: 'bot-a', sessionId: 'bot-group-member-a-main' },
      { botId: 'bot-b', sessionId: 'bot-group-member-b-main' }
    ],
    threads: [
      {
        id: 'thread-1',
        title: 'Hotfix',
        createdAt: 0,
        members: [{ botId: 'bot-a', sessionId: 'bot-group-member-a-thread' }]
      },
      {
        id: 'thread-2',
        title: '',
        createdAt: 0,
        members: [
          { botId: 'bot-a', sessionId: 'bot-group-member-a-main' },
          { botId: 'bot-a', sessionId: 'bot-group-member-a-untitled' }
        ]
      }
    ]
  }
]

it('lists a bot’s unique group and thread member chats with room titles', () => {
  expect(botGroupMemberChats('bot-a', GROUPS)).toEqual([
    { paneKey: chatPaneKey('bot-group-member-a-main'), title: 'Release Crew' },
    { paneKey: chatPaneKey('bot-group-member-a-thread'), title: 'Hotfix' },
    { paneKey: chatPaneKey('bot-group-member-a-untitled'), title: 'Release Crew' }
  ])
})

it('promotes bot home status for fresh group member work without letting failures mask or ask', () => {
  const scope = botOthersWorkScope(undefined)
  const homeDone = entry('pane-home', 'done')
  const groupWorking = entry(chatPaneKey('bot-group-member-a-main'), 'working')
  const groupWaiting = entry(chatPaneKey('bot-group-member-a-thread'), 'waiting')
  const groupFailed = entry(chatPaneKey('bot-group-member-a-main'), 'done', {
    mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: NOW - 1_000 }
  })
  const groupStale = entry(chatPaneKey('bot-group-member-a-main'), 'working', {
    updatedAt: NOW - 60 * 60 * 1_000
  })

  expect(
    rankBotHomeStatusWithGroupEntries({
      localEntries: [homeDone],
      groupEntries: [groupWorking],
      scope,
      titleStatus: 'active',
      baseStatus: 'done',
      now: NOW
    })
  ).toBe('working')

  expect(
    rankBotHomeStatusWithGroupEntries({
      localEntries: [entry('pane-home', 'working')],
      groupEntries: [groupWaiting],
      scope,
      titleStatus: 'active',
      baseStatus: 'working',
      now: NOW
    })
  ).toBe('permission')

  expect(
    rankBotHomeStatusWithGroupEntries({
      localEntries: [entry('pane-home', 'working')],
      groupEntries: [groupFailed],
      scope,
      titleStatus: 'active',
      baseStatus: 'working',
      now: NOW
    })
  ).toBe('working')

  expect(
    rankBotHomeStatusWithGroupEntries({
      localEntries: [homeDone],
      groupEntries: [groupFailed],
      scope,
      titleStatus: 'active',
      baseStatus: 'done',
      now: NOW
    })
  ).toBe('done')

  expect(
    rankBotHomeStatusWithGroupEntries({
      localEntries: [homeDone],
      groupEntries: [
        groupStale,
        entry(chatPaneKey('bot-group-member-a-thread'), 'working', { sessionBoundary: true }),
        entry(chatPaneKey('bot-group-member-a-untitled'), 'working', { restoredUnconfirmed: true })
      ],
      scope,
      titleStatus: 'active',
      baseStatus: 'done',
      now: NOW
    })
  ).toBe('done')

  expect(
    rankBotHomeStatusWithGroupEntries({
      localEntries: [homeDone],
      groupEntries: [groupWorking],
      scope: botOthersWorkScope({
        chatIds: [],
        paneKeys: [groupWorking.paneKey],
        dispatchIds: [],
        workspaces: [],
        automationIds: []
      }),
      titleStatus: 'active',
      baseStatus: 'done',
      now: NOW
    })
  ).toBe('done')
})

it('collects fresh non-boundary activity flags only for the requested bot’s group sessions', () => {
  const map = new Map<string, AgentStatusEntry>([
    [
      chatPaneKey('bot-group-member-b-main'),
      entry(chatPaneKey('bot-group-member-b-main'), 'working')
    ],
    [
      chatPaneKey('bot-group-member-a-main'),
      entry(chatPaneKey('bot-group-member-a-main'), 'working', { sessionBoundary: true })
    ]
  ])
  expect(botGroupMemberActivityFlags('bot-a', GROUPS, map, NOW)).toBeNull()

  map.set(
    chatPaneKey('bot-group-member-a-thread'),
    entry(chatPaneKey('bot-group-member-a-thread'), 'working')
  )
  expect(botGroupMemberActivityFlags('bot-a', GROUPS, map, NOW)?.hasLiveWorking).toBe(true)
})
