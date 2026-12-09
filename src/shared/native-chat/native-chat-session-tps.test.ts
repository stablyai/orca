import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnLifecycle } from '../agent-session/journal/agent-journal-turn-lifecycle'
import {
  createSessionTpsStore,
  estimateTokensFromText,
  formatSessionTpsLabel
} from './native-chat-session-tps'

function makeTurnItem(
  turn: AgentJournalTurnLifecycle,
  sequence: number,
  itemId = `turn:${turn.turnId}`
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: turn.startedAt ?? 1_000,
    body: {
      kind: 'turn',
      ...turn
    }
  }
}

function makeAssistantItem(
  itemId: string,
  text: string,
  sequence: number,
  observedAt: number,
  turnItemId?: string
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt,
    ...(turnItemId ? { turnScope: { kind: 'turn' as const, turnItemId } } : {}),
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text }]
    }
  }
}

describe('native-chat-session-tps', () => {
  it('estimates bilingual CJK and ASCII text with weighted char heuristics', () => {
    expect(estimateTokensFromText('')).toBe(0)
    expect(estimateTokensFromText('hello world test')).toBeCloseTo(4, 5)
    expect(estimateTokensFromText('你好世界测试')).toBeCloseTo(3.9, 5)
  })

  it('prefers exact provider outputTokens over streamed text and formats without ~', () => {
    const store = createSessionTpsStore()
    const items: AgentJournalRenderItem[] = [
      makeTurnItem(
        {
          turnId: 't1',
          state: 'completed',
          startedAt: 10_000,
          completedAt: 15_000,
          durationMs: 4_000,
          contextUsage: {
            used: {
              kind: 'estimate',
              capturedAt: 15_000,
              usage: {
                inputTokens: 50_000,
                cacheCreationInputTokens: 0,
                cacheReadInputTokens: 40_000,
                outputTokens: 200
              }
            }
          }
        },
        1
      ),
      makeAssistantItem('m1', 'A short reply.', 2, 11_000, 'turn:t1')
    ]

    const snap = store.record('session-exact', { journalItems: items, isWorking: false }, 16_000)
    expect(snap).toMatchObject({
      sessionId: 'session-exact',
      source: 'exact',
      live: false,
      outputTokens: 200,
      durationMs: 4_000
    })
    expect(snap?.tps).toBeCloseTo(50, 5)
    expect(formatSessionTpsLabel(snap!)).toBe('50.0 tok/s')
  })

  it('tracks live streaming character deltas with ~ prefix and updates as chunks arrive', () => {
    const store = createSessionTpsStore()
    const baseTurn = makeTurnItem({ turnId: 't-live', state: 'running', startedAt: 1_000 }, 1)

    const s1 = store.record(
      'session-stream',
      {
        journalItems: [
          baseTurn,
          makeAssistantItem('m1', 'Initial streamed text.', 2, 1_200, 'turn:t-live')
        ],
        turnId: 't-live',
        isWorking: true
      },
      1_200
    )
    expect(s1).toBeNull()

    const s2 = store.record(
      'session-stream',
      {
        journalItems: [
          baseTurn,
          makeAssistantItem(
            'm1',
            `Initial streamed text.${'a'.repeat(40)}`,
            2,
            1_200,
            'turn:t-live'
          )
        ],
        turnId: 't-live',
        isWorking: true
      },
      2_200
    )
    expect(s2).toMatchObject({ source: 'estimated', live: true })
    expect(s2?.tps).toBeCloseTo(10, 1)
    expect(formatSessionTpsLabel(s2!)).toBe('~10.0 tok/s')

    const s3 = store.record(
      'session-stream',
      {
        journalItems: [
          baseTurn,
          makeAssistantItem(
            'm1',
            `Initial streamed text.${'a'.repeat(200)}`,
            2,
            1_200,
            'turn:t-live'
          )
        ],
        turnId: 't-live',
        isWorking: true
      },
      3_200
    )
    expect(s3).toMatchObject({ source: 'estimated', live: true })
    expect(s3?.tps).toBeCloseTo(25, 1)
    expect(formatSessionTpsLabel(s3!)).toBe('~25.0 tok/s')
  })

  it('isolates sessions strictly and never bleeds TPS across chat switches', () => {
    const store = createSessionTpsStore()

    const sessionAItems: AgentJournalRenderItem[] = [
      makeTurnItem(
        {
          turnId: 'ta',
          state: 'completed',
          startedAt: 10_000,
          completedAt: 12_000,
          durationMs: 2_000,
          contextUsage: {
            used: {
              kind: 'estimate',
              capturedAt: 12_000,
              usage: {
                inputTokens: 1_000,
                cacheCreationInputTokens: 0,
                cacheReadInputTokens: 0,
                outputTokens: 160
              }
            }
          }
        },
        1
      )
    ]

    const sessionBItems: AgentJournalRenderItem[] = [
      makeTurnItem(
        {
          turnId: 'tb',
          state: 'completed',
          startedAt: 20_000,
          completedAt: 24_000,
          durationMs: 4_000,
          contextUsage: {
            used: {
              kind: 'estimate',
              capturedAt: 24_000,
              usage: {
                inputTokens: 1_000,
                cacheCreationInputTokens: 0,
                cacheReadInputTokens: 0,
                outputTokens: 60
              }
            }
          }
        },
        1
      )
    ]

    const snapA1 = store.record('chat-A', { journalItems: sessionAItems, isWorking: false }, 30_000)
    expect(formatSessionTpsLabel(snapA1!)).toBe('80.0 tok/s')

    const snapB1 = store.record('chat-B', { journalItems: sessionBItems, isWorking: false }, 30_500)
    expect(formatSessionTpsLabel(snapB1!)).toBe('15.0 tok/s')

    const snapC = store.record('chat-C', { journalItems: [], isWorking: false }, 31_000)
    expect(snapC).toBeNull()

    const snapA2 = store.record('chat-A', { journalItems: sessionAItems, isWorking: false }, 31_500)
    expect(formatSessionTpsLabel(snapA2!)).toBe('80.0 tok/s')
  })

  it('never fabricates TPS from input or cache tokens when outputTokens is 0 and no text exists', () => {
    const store = createSessionTpsStore()
    const items: AgentJournalRenderItem[] = [
      makeTurnItem(
        {
          turnId: 't-input-only',
          state: 'completed',
          startedAt: 1_000,
          completedAt: 5_000,
          durationMs: 4_000,
          contextUsage: {
            used: {
              kind: 'estimate',
              capturedAt: 5_000,
              usage: {
                inputTokens: 120_000,
                cacheCreationInputTokens: 50_000,
                cacheReadInputTokens: 800_000,
                outputTokens: 0
              }
            }
          }
        },
        1
      )
    ]

    expect(
      store.record('session-no-output', { journalItems: items, isWorking: false }, 6_000)
    ).toBeNull()
  })

  it('upgrades from estimated streaming rate to exact rate when outputTokens arrives', () => {
    const store = createSessionTpsStore()
    const runningTurn = makeTurnItem({ turnId: 't-up', state: 'running', startedAt: 1_000 }, 1)

    store.record(
      'session-upgrade',
      {
        journalItems: [runningTurn, makeAssistantItem('m1', 'a'.repeat(20), 2, 1_100, 'turn:t-up')],
        turnId: 't-up',
        isWorking: true
      },
      1_100
    )
    const liveEst = store.record(
      'session-upgrade',
      {
        journalItems: [
          runningTurn,
          makeAssistantItem('m1', 'a'.repeat(100), 2, 1_100, 'turn:t-up')
        ],
        turnId: 't-up',
        isWorking: true
      },
      2_100
    )
    expect(liveEst).toMatchObject({ source: 'estimated', live: true })
    expect(formatSessionTpsLabel(liveEst!)).toBe('~20.0 tok/s')

    const completedTurn = makeTurnItem(
      {
        turnId: 't-up',
        state: 'completed',
        startedAt: 1_000,
        completedAt: 3_000,
        durationMs: 2_000,
        contextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: 3_000,
            usage: {
              inputTokens: 2_000,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 64
            }
          }
        }
      },
      1
    )
    const finalExact = store.record(
      'session-upgrade',
      {
        journalItems: [
          completedTurn,
          makeAssistantItem('m1', 'a'.repeat(100), 2, 1_100, 'turn:t-up')
        ],
        isWorking: false
      },
      3_100
    )
    expect(finalExact).toMatchObject({ source: 'exact', live: false })
    expect(formatSessionTpsLabel(finalExact!)).toBe('32.0 tok/s')
  })

  it('keeps concurrent streaming sessions isolated across A -> B -> A switching', () => {
    const store = createSessionTpsStore()
    const turnA = makeTurnItem({ turnId: 'ta-live', state: 'running', startedAt: 10_000 }, 1)
    const turnB = makeTurnItem({ turnId: 'tb-live', state: 'running', startedAt: 10_000 }, 1)

    store.record(
      'stream-A',
      {
        journalItems: [turnA, makeAssistantItem('ma', 'a'.repeat(40), 2, 10_000, 'turn:ta-live')],
        turnId: 'ta-live',
        isWorking: true
      },
      10_000
    )
    const snapA1 = store.record(
      'stream-A',
      {
        journalItems: [turnA, makeAssistantItem('ma', 'a'.repeat(240), 2, 10_000, 'turn:ta-live')],
        turnId: 'ta-live',
        isWorking: true
      },
      11_000
    )
    expect(snapA1).toMatchObject({ sessionId: 'stream-A', live: true })
    expect(formatSessionTpsLabel(snapA1!)).toBe('~50.0 tok/s')

    const snapB1 = store.record(
      'stream-B',
      {
        journalItems: [turnB, makeAssistantItem('mb', 'b'.repeat(80), 2, 10_000, 'turn:tb-live')],
        turnId: 'tb-live',
        isWorking: true
      },
      12_000
    )
    expect(snapB1).toMatchObject({ sessionId: 'stream-B', live: true })
    expect(formatSessionTpsLabel(snapB1!)).toBe('~10.0 tok/s')

    const snapB2 = store.record(
      'stream-B',
      {
        journalItems: [turnB, makeAssistantItem('mb', 'b'.repeat(120), 2, 10_000, 'turn:tb-live')],
        turnId: 'tb-live',
        isWorking: true
      },
      13_000
    )
    expect(snapB2).toMatchObject({ sessionId: 'stream-B', live: true })
    expect(formatSessionTpsLabel(snapB2!)).toBe('~10.0 tok/s')

    const snapA2 = store.record(
      'stream-A',
      {
        journalItems: [turnA, makeAssistantItem('ma', 'a'.repeat(640), 2, 10_000, 'turn:ta-live')],
        turnId: 'ta-live',
        isWorking: true
      },
      13_000
    )
    expect(snapA2).toMatchObject({ sessionId: 'stream-A', live: true })
    expect(formatSessionTpsLabel(snapA2!)).toBe('~50.0 tok/s')
  })

  it('drops pre-clear turns after a context clear boundary', () => {
    const store = createSessionTpsStore()
    const oldTurn = makeTurnItem(
      {
        turnId: 't-old',
        state: 'completed',
        startedAt: 1_000,
        completedAt: 3_000,
        durationMs: 2_000,
        contextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: 3_000,
            usage: {
              inputTokens: 500,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 100
            }
          }
        }
      },
      1
    )
    const clearItem: AgentJournalRenderItem = {
      itemId: 'clear-1',
      revision: 1,
      sequence: 2,
      observedAt: 4_000,
      body: {
        kind: 'status',
        text: 'Context cleared',
        contextClear: { operationId: 'clear-op-1', afterFence: 1, clearedAt: 4_000 }
      }
    }

    expect(
      formatSessionTpsLabel(
        store.record('chat-clear', { journalItems: [oldTurn], isWorking: false }, 3_500)!
      )
    ).toBe('50.0 tok/s')
    expect(
      store.record('chat-clear', { journalItems: [oldTurn, clearItem], isWorking: false }, 4_500)
    ).toBeNull()
  })

  it('does not inherit usage or assistant text from a loaded older turn when latestTurn names a newer unloaded turn', () => {
    const store = createSessionTpsStore()
    const olderUser: AgentJournalRenderItem = {
      itemId: 'user:1',
      revision: 1,
      sequence: 1,
      observedAt: 900,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'First prompt' }] }
    }
    const olderTurn = makeTurnItem(
      {
        turnId: 't1',
        state: 'completed',
        userItemId: 'user:1',
        startedAt: 1_000,
        completedAt: 3_000,
        durationMs: 2_000,
        contextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: 3_000,
            usage: {
              inputTokens: 1_000,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 200
            }
          }
        }
      },
      2
    )
    const olderAssistant: AgentJournalRenderItem = {
      itemId: 'assistant:1',
      revision: 1,
      sequence: 3,
      observedAt: 2_500,
      turnScope: { kind: 'turn', turnItemId: olderTurn.itemId },
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [
          {
            type: 'text',
            text: 'A long assistant response belonging strictly to t1 that must never be counted under t2.'
          }
        ]
      }
    }

    const snap = store.record(
      'chat-unloaded-turn',
      {
        journalItems: [olderUser, olderTurn, olderAssistant],
        latestTurn: { turnId: 't2', state: 'running', startedAt: 5_000 },
        turnId: 't2',
        isWorking: true
      },
      6_000
    )
    expect(snap).toBeNull()

    // Valid T2 provider usage is still accepted even when T2's user/turn rows are not loaded yet.
    const snapWithT2Usage = store.record(
      'chat-unloaded-turn',
      {
        journalItems: [olderUser, olderTurn, olderAssistant],
        latestTurn: { turnId: 't2', state: 'running', startedAt: 5_000 },
        turnId: 't2',
        liveContextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: 6_000,
            usage: {
              inputTokens: 400,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 50
            }
          }
        },
        isWorking: true
      },
      6_000
    )
    expect(snapWithT2Usage).toMatchObject({
      source: 'exact',
      live: true,
      outputTokens: 50
    })
  })

  it('reports matching window token delta alongside window duration and clears stale live TPS after stall', () => {
    const store = createSessionTpsStore()
    const runningTurn = makeTurnItem({ turnId: 't-win', state: 'running', startedAt: 1_000 }, 1)

    store.record(
      'chat-window',
      {
        journalItems: [runningTurn],
        turnId: 't-win',
        isWorking: true,
        liveContextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: 1_000,
            usage: {
              inputTokens: 100,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 10
            }
          }
        }
      },
      1_000
    )

    const liveSnap = store.record(
      'chat-window',
      {
        journalItems: [runningTurn],
        turnId: 't-win',
        isWorking: true,
        liveContextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: 2_000,
            usage: {
              inputTokens: 100,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 60
            }
          }
        }
      },
      2_000
    )
    expect(liveSnap).toMatchObject({
      source: 'exact',
      live: true,
      outputTokens: 50,
      durationMs: 1_000
    })
    expect(liveSnap?.tps).toBeCloseTo(50, 5)

    // After 8 seconds with no new output (> 6s rolling window), stale speed clears instead of repeating 50 tok/s.
    const stalledSnap = store.record(
      'chat-window',
      {
        journalItems: [runningTurn],
        turnId: 't-win',
        isWorking: true,
        liveContextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: 2_000,
            usage: {
              inputTokens: 100,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 60
            }
          }
        }
      },
      10_000
    )
    expect(stalledSnap).toBeNull()
  })
})
