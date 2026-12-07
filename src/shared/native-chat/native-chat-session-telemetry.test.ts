import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnLifecycle } from '../agent-session/journal/agent-journal-turn-lifecycle'
import {
  computeSessionCumulativeUsage,
  createSessionCumulativeUsageStore,
  resolveNativeChatSessionRunState
} from './native-chat-session-telemetry'

function makeTurnItem(
  turn: AgentJournalTurnLifecycle,
  sequence: number,
  extra?: Partial<AgentJournalRenderItem>
): AgentJournalRenderItem {
  return {
    itemId: `turn:${turn.turnId}`,
    revision: 1,
    sequence,
    observedAt: turn.startedAt ?? 1_000,
    ...extra,
    body: {
      kind: 'turn',
      ...turn
    }
  }
}

describe('native-chat-session-telemetry', () => {
  it('maps session run state transitions across awaiting input, stopping, working, failed, and idle', () => {
    expect(
      resolveNativeChatSessionRunState({
        isWorking: true,
        awaitingInput: true
      })
    ).toBe('awaiting_input')

    expect(
      resolveNativeChatSessionRunState({
        isWorking: true,
        stopping: true
      })
    ).toBe('stopping')

    expect(
      resolveNativeChatSessionRunState({
        isWorking: true
      })
    ).toBe('working')

    expect(
      resolveNativeChatSessionRunState({
        isWorking: false,
        hasReadError: true
      })
    ).toBe('failed')

    expect(
      resolveNativeChatSessionRunState({
        isWorking: false,
        latestTurn: { turnId: 't-fail', state: 'completed', outcome: 'failure' }
      })
    ).toBe('failed')

    expect(
      resolveNativeChatSessionRunState({
        isWorking: false,
        latestTurn: { turnId: 't-ok', state: 'completed', outcome: 'success' }
      })
    ).toBe('idle')

    expect(resolveNativeChatSessionRunState({ isWorking: false })).toBe('idle')
  })

  it('aggregates cumulative non-overlapping tokens across restored turns without double-counting cache or live turn updates', () => {
    const items: AgentJournalRenderItem[] = [
      makeTurnItem(
        {
          turnId: 't1',
          state: 'completed',
          contextUsage: {
            used: {
              kind: 'estimate',
              capturedAt: 1_000,
              usage: {
                inputTokens: 1_000,
                cacheCreationInputTokens: 500,
                cacheReadInputTokens: 2_000,
                outputTokens: 300
              }
            }
          }
        },
        1
      ),
      // Subagent turn must not inflate main-session cumulative total.
      makeTurnItem(
        {
          turnId: 'sub-1',
          state: 'completed',
          contextUsage: {
            used: {
              kind: 'estimate',
              capturedAt: 1_500,
              usage: {
                inputTokens: 9_000,
                cacheCreationInputTokens: 0,
                cacheReadInputTokens: 0,
                outputTokens: 900
              }
            }
          }
        },
        2,
        { agentId: 'subagent-a' }
      ),
      // Active turn already wrote an earlier revision to the journal; liveContextUsage must replace it, not add twice.
      makeTurnItem(
        {
          turnId: 't2',
          state: 'running',
          contextUsage: {
            used: {
              kind: 'estimate',
              capturedAt: 2_000,
              usage: {
                inputTokens: 400,
                cacheCreationInputTokens: 0,
                cacheReadInputTokens: 1_000,
                outputTokens: 50
              }
            }
          }
        },
        3
      )
    ]

    const result = computeSessionCumulativeUsage({
      journalItems: items,
      turnId: 't2',
      liveContextUsage: {
        used: {
          kind: 'estimate',
          capturedAt: 2_500,
          usage: {
            inputTokens: 400,
            cacheCreationInputTokens: 100,
            cacheReadInputTokens: 3_000,
            outputTokens: 200
          }
        }
      }
    })

    // t1: 1000 + 500 + 2000 + 300 = 3800
    // t2 (replaced by live): 400 + 100 + 3000 + 200 = 3700
    // total: 7500 across 2 turns
    expect(result).toEqual({
      totalTokens: 7_500,
      inputTokens: 1_400,
      outputTokens: 500,
      cacheReadInputTokens: 5_000,
      cacheCreationInputTokens: 600,
      turnsCounted: 2
    })
  })

  it('retains lifetime cumulative usage across a /clear boundary when session is idle', () => {
    const items: AgentJournalRenderItem[] = [
      makeTurnItem(
        {
          turnId: 't-before-clear',
          state: 'completed',
          contextUsage: {
            used: {
              kind: 'estimate',
              capturedAt: 1_000,
              usage: {
                inputTokens: 800,
                cacheCreationInputTokens: 0,
                cacheReadInputTokens: 200,
                outputTokens: 100
              }
            }
          }
        },
        1
      ),
      {
        itemId: 'clear-1',
        revision: 1,
        sequence: 2,
        observedAt: 2_000,
        body: {
          kind: 'status',
          text: 'Context cleared',
          contextClear: { operationId: 'clear-op-1', afterFence: 1, clearedAt: 2_000 }
        }
      }
    ]

    expect(computeSessionCumulativeUsage({ journalItems: items })).toEqual({
      totalTokens: 1_100,
      inputTokens: 800,
      outputTokens: 100,
      cacheReadInputTokens: 200,
      cacheCreationInputTokens: 0,
      turnsCounted: 1
    })
  })

  it('returns null instead of fabricating cumulative usage for context-only reports or usage-free providers', () => {
    const reportOnlyItems: AgentJournalRenderItem[] = [
      makeTurnItem(
        {
          turnId: 't-codex-report',
          state: 'completed',
          contextUsage: {
            used: {
              kind: 'report',
              model: 'unknown',
              usedTokens: 42_000,
              windowTokens: 200_000,
              percentage: 21,
              categories: [],
              capturedAt: 1_000
            }
          }
        },
        1
      ),
      // ACP usage_update estimate carries only context window tokens (output=0, cache=0).
      makeTurnItem(
        {
          turnId: 't-acp-window-only',
          state: 'completed',
          contextUsage: {
            used: {
              kind: 'estimate',
              capturedAt: 2_000,
              usage: {
                inputTokens: 35_000,
                cacheCreationInputTokens: 0,
                cacheReadInputTokens: 0,
                outputTokens: 0
              }
            }
          }
        },
        2
      )
    ]

    expect(computeSessionCumulativeUsage({ journalItems: reportOnlyItems })).toBeNull()
    expect(computeSessionCumulativeUsage({ journalItems: [] })).toBeNull()
  })

  it('retains observed turn usage across transcript window trimming and context report overwrites per session', () => {
    const store = createSessionCumulativeUsageStore()
    const turn1 = makeTurnItem(
      {
        turnId: 't1',
        state: 'completed',
        contextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: 1_000,
            usage: {
              inputTokens: 1_000,
              cacheCreationInputTokens: 200,
              cacheReadInputTokens: 300,
              outputTokens: 100
            }
          }
        }
      },
      1
    )
    const turn2 = makeTurnItem(
      {
        turnId: 't2',
        state: 'completed',
        contextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: 2_000,
            usage: {
              inputTokens: 500,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 400,
              outputTokens: 100
            }
          }
        }
      },
      2
    )

    expect(store.record('session-1', { journalItems: [turn1, turn2] })?.totalTokens).toBe(2_600)

    // Reducer trims turn1 out of the loaded window and turn2 gets overwritten by a /context report.
    const turn2ReportOnly = makeTurnItem(
      {
        turnId: 't2',
        state: 'completed',
        contextUsage: {
          used: {
            kind: 'report',
            model: 'claude-sonnet',
            usedTokens: 12_000,
            windowTokens: 200_000,
            percentage: 6,
            categories: [],
            capturedAt: 3_000
          }
        }
      },
      2
    )
    expect(store.record('session-1', { journalItems: [turn2ReportOnly] })).toEqual({
      totalTokens: 2_600,
      inputTokens: 1_500,
      outputTokens: 200,
      cacheReadInputTokens: 700,
      cacheCreationInputTokens: 200,
      turnsCounted: 2
    })

    // Unrelated session remains strictly isolated.
    expect(store.record('session-2', { journalItems: [] })).toBeNull()
  })
})
