import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalTurnLifecycle
} from '../../../agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '../../../agent-session/agent-session-wire'
import { projectStructuredItemsToNativeChat } from '../../../agent-session/view/structured-agent-session-projection'
import { selectStructuredAgentTurnBars } from '../../../agent-session/view/structured-agent-session-turn-timing'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession
} from '../../../agent-session/view/live-read/structured-agent-session-reducer'
import { selectNativeChatTurnStatuses } from './native-chat-turn-status'
import { nativeChatTurnMembership } from './native-chat-turn-membership'
import { nativeChatTurnFold, nativeChatTurnFoldRow } from '../folding/native-chat-turn-fold'

function row(itemId: string, sequence: number, body: AgentJournalItemBody): AgentJournalRenderItem {
  return {
    itemId,
    sequence,
    body,
    revision: 0,
    observedAt: 1_000 + sequence,
    turnScope: { kind: 'turn', turnItemId: 'tA' }
  }
}

const tail = [
  row('progress', 50, {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text: 'Checking the files.' }]
  }),
  row('tool', 51, {
    kind: 'tool-call',
    name: 'shell',
    input: { command: 'ls' },
    callId: 'call-1',
    state: 'completed'
  }),
  row('answer', 52, {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text: 'Done.' }]
  })
]

function latest(
  turn: Pick<AgentJournalTurnLifecycle, 'state' | 'completedAt'>
): AgentSessionLatestTurn {
  return {
    itemId: 'tA',
    observedAt: 1_001,
    turn: { turnId: 'tA', userItemId: 'A', startedAt: 1_000, ...turn }
  }
}

function foldedIds(latestTurn: AgentSessionLatestTurn): string[] {
  const messages = projectStructuredItemsToNativeChat(tail)
  const journal = { items: tail, submissions: [], latestTurn }
  const { turnKeys } = nativeChatTurnMembership(messages, journal)
  const { settledTurns } = selectStructuredAgentTurnBars(tail, [], null, latestTurn)
  const { completedByTurn } = selectNativeChatTurnStatuses(
    {},
    {
      activeTurnKey: 'none',
      isWorking: false,
      thinking: false,
      settledByTurn: settledTurns
    }
  )
  const settledTurnKeys = new Set(
    Object.entries(completedByTurn)
      .filter(([, status]) => status.workedSeconds != null)
      .map(([turnKey]) => turnKey)
  )
  const { foldedRows } = nativeChatTurnFold({
    rows: messages.map((message, index) =>
      nativeChatTurnFoldRow(message, turnKeys[index], undefined)
    ),
    settledTurnKeys,
    expandedTurnKeys: new Set()
  })
  return messages.filter((_, index) => foldedRows.has(index)).map((message) => message.id)
}

describe('a completed turn whose record is above the loaded rows', () => {
  it('folds its activity under the turn bar and keeps the answer visible', () => {
    const folded = foldedIds(latest({ state: 'completed', completedAt: 61_000 }))
    expect(folded).toEqual(['progress', 'tool'])
  })

  it('times the turn from the host record', () => {
    const { settledTurns } = selectStructuredAgentTurnBars(
      tail,
      [],
      null,
      latest({ state: 'completed', completedAt: 61_000 })
    )
    expect(settledTurns.get('tA')?.workedSeconds).toBe(60)
  })

  it('leaves a running turn unsettled', () => {
    const { settledTurns } = selectStructuredAgentTurnBars(
      tail,
      [],
      'tA',
      latest({ state: 'running' })
    )
    expect(settledTurns.has('tA')).toBe(false)
    expect(foldedIds(latest({ state: 'running' }))).toEqual([])
  })

  it('stays folded when one batch ends it and opens the next turn', () => {
    const running = latest({ state: 'running' })
    const ended = latest({ state: 'completed', completedAt: 61_000 })
    const next: AgentSessionLatestTurn = {
      itemId: 'tB',
      observedAt: 62_000,
      turn: { turnId: 'tB', userItemId: 'B', startedAt: 62_000, state: 'running' }
    }
    const state = reduceStructuredAgentSession(
      {
        ...EMPTY_STRUCTURED_AGENT_SESSION,
        epoch: 'e',
        cursor: { epoch: 'e', sequence: 52 },
        fence: 1,
        items: tail,
        hasOlder: true,
        status: 'ready',
        latestTurn: running
      },
      {
        type: 'event',
        event: {
          type: 'batch',
          sessionId: 's',
          batch: {
            cursor: { epoch: 'e', sequence: 53 },
            items: [
              { ...row('tA', 1, { kind: 'turn', ...ended.turn }), revision: 1 },
              row('tB', 53, { kind: 'turn', ...next.turn })
            ],
            removedItemIds: [],
            submissions: []
          },
          latestTurn: next
        }
      },
      0
    )
    expect(state.items.map((item) => item.itemId)).toEqual(['progress', 'tool', 'answer', 'tB'])
    if (!state.latestTurn) {
      throw new Error('The next turn is running')
    }
    expect(foldedIds(state.latestTurn)).toEqual(['progress', 'tool'])
    // Its loaded edits are not the whole turn's.
    expect(
      nativeChatTurnMembership(projectStructuredItemsToNativeChat(state.items), {
        items: state.items,
        submissions: [],
        latestTurn: state.latestTurn
      }).partialTurnKey
    ).toBe('tA')
  })

  it('keys an older cut turn only while its start can still load, so its rows never stay hidden', () => {
    const next: AgentJournalTurnLifecycle = {
      turnId: 'tB',
      userItemId: 'B',
      startedAt: 62_000,
      state: 'completed',
      completedAt: 70_000
    }
    const steer = row('steer', 49, {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Also check the tests.' }]
    })
    const items = [steer, ...tail, row('tB', 53, { kind: 'turn', ...next })]
    const stale = { ...latest({ state: 'completed', completedAt: 500 }), itemId: 'tOld' }
    const messages = projectStructuredItemsToNativeChat(items)
    const membership = (hasOlder: boolean) =>
      nativeChatTurnMembership(messages, {
        items,
        submissions: [],
        latestTurn: { itemId: 'tB', observedAt: 62_000, turn: next, unloadedPrevious: stale },
        hasOlder
      })
    expect(membership(true)).toMatchObject({
      cutTurnKey: 'tA',
      partialTurnKey: 'tA',
      turnKeys: ['tA', 'tA', 'tA', 'tA']
    })
    expect(membership(true).liveTurnKey).toBeUndefined()
    expect(membership(false).cutTurnKey).toBeUndefined()
    expect(membership(false).turnKeys).toEqual(['steer', undefined, undefined, undefined])
  })
})
