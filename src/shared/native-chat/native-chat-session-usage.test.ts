import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnLifecycle } from '../agent-session/journal/agent-journal-turn-lifecycle'
import {
  computeSessionCumulativeUsage,
  createSessionCumulativeUsageStore
} from './native-chat-session-usage'

function makeTurnItem(turn: AgentJournalTurnLifecycle, sequence: number): AgentJournalRenderItem {
  return {
    itemId: `turn:${turn.turnId}`,
    revision: 1,
    sequence,
    observedAt: turn.startedAt ?? 1_000,
    body: { kind: 'turn', ...turn }
  }
}

describe('native-chat-session-usage baseline reconciliation', () => {
  it('reconciles off-page latestTurn against baseline countedTurnIds without double counting', () => {
    const offPageSettledTurn: AgentJournalTurnLifecycle = {
      turnId: 't-offpage',
      state: 'completed',
      completedAt: 2_000,
      contextUsage: {
        turnSpend: {
          inputTokens: 100,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
          outputTokens: 20
        },
        turnSpendCapturedAt: 2_000
      }
    }

    // Baseline already counted t-offpage -> must not add 120 twice even though journalItems omits it.
    expect(
      computeSessionCumulativeUsage({
        journalItems: [],
        latestTurn: offPageSettledTurn,
        journalSpend: {
          settled: {
            totalTokens: 120,
            inputTokens: 100,
            outputTokens: 20,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            turnsCounted: 1
          },
          settledThroughSequence: 10,
          countedTurnIds: ['t-offpage']
        }
      })
    ).toEqual({
      totalTokens: 120,
      inputTokens: 100,
      outputTokens: 20,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      turnsCounted: 1
    })

    // Baseline counted only an earlier turn -> off-page latestTurn must still be added.
    expect(
      computeSessionCumulativeUsage({
        journalItems: [],
        latestTurn: offPageSettledTurn,
        journalSpend: {
          settled: {
            totalTokens: 300,
            inputTokens: 250,
            outputTokens: 50,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            turnsCounted: 1
          },
          settledThroughSequence: 10,
          countedTurnIds: ['t-earlier']
        }
      })
    ).toEqual({
      totalTokens: 420,
      inputTokens: 350,
      outputTokens: 70,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      turnsCounted: 2
    })
  })

  it('retains overwritten legacy turns not counted by the baseline even when later turns advance the watermark', () => {
    const store = createSessionCumulativeUsageStore()
    const legacyTurn = makeTurnItem(
      {
        turnId: 't-legacy',
        state: 'completed',
        contextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: 2_000,
            usage: {
              inputTokens: 100,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 30,
              outputTokens: 20
            }
          }
        }
      },
      20
    )

    expect(store.record('session-legacy', { journalItems: [legacyTurn] }, 'e1')?.totalTokens).toBe(
      150
    )

    const legacyOverwritten = makeTurnItem(
      {
        turnId: 't-legacy',
        state: 'completed',
        contextUsage: {
          used: {
            kind: 'report',
            model: 'claude-sonnet',
            usedTokens: 12_000,
            windowTokens: 200_000,
            percentage: 6,
            categories: [],
            capturedAt: 2_500
          }
        }
      },
      20
    )

    // Null baseline (only overwritten legacy turn in DB) keeps the retained 150 tokens.
    expect(
      store.record(
        'session-legacy',
        {
          journalItems: [legacyOverwritten],
          journalSpend: { settled: null, settledThroughSequence: 0, countedTurnIds: [] }
        },
        'e1'
      )
    ).toEqual({
      totalTokens: 150,
      inputTokens: 100,
      outputTokens: 20,
      cacheReadInputTokens: 30,
      cacheCreationInputTokens: 0,
      turnsCounted: 1
    })

    // Non-null baseline covering seq 10 and seq 30 (past seq 20) still keeps uncounted t-legacy.
    expect(
      store.record(
        'session-legacy',
        {
          journalItems: [legacyOverwritten],
          journalSpend: {
            settled: {
              totalTokens: 360,
              inputTokens: 300,
              outputTokens: 60,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
              turnsCounted: 2
            },
            settledThroughSequence: 30,
            countedTurnIds: ['t-before', 't-after']
          }
        },
        'e1'
      )
    ).toEqual({
      totalTokens: 510,
      inputTokens: 400,
      outputTokens: 80,
      cacheReadInputTokens: 30,
      cacheCreationInputTokens: 0,
      turnsCounted: 3
    })
  })

  it('orders billable spend by its own timestamp so a window-only update never promotes stale journal spend', () => {
    const store = createSessionCumulativeUsageStore()
    const journalRow = makeTurnItem(
      {
        turnId: 't-window-race',
        state: 'running',
        contextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: 1_000,
            usage: {
              inputTokens: 100,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 20
            }
          },
          turnSpend: {
            inputTokens: 100,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 20
          },
          turnSpendCapturedAt: 1_000
        }
      },
      1
    )

    // Throttled newer live reading publishes 240 tokens at t=2000.
    const live = store.record('session-window-race', {
      journalItems: [journalRow],
      turnId: 't-window-race',
      liveContextUsage: {
        used: {
          kind: 'estimate',
          capturedAt: 2_000,
          usage: {
            inputTokens: 200,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 40
          }
        },
        turnSpend: {
          inputTokens: 200,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
          outputTokens: 40
        },
        turnSpendCapturedAt: 2_000
      }
    })
    expect(live?.totalTokens).toBe(240)

    // Earlier /context response updates ONLY the journal window to t=3000 while journal spend stays at t=1000.
    const windowUpdatedJournalRow = makeTurnItem(
      {
        turnId: 't-window-race',
        state: 'running',
        contextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: 1_000,
            usage: {
              inputTokens: 100,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 20
            }
          },
          turnSpend: {
            inputTokens: 100,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 20
          },
          turnSpendCapturedAt: 1_000,
          window: { tokens: 200_000, capturedAt: 3_000 }
        }
      },
      1
    )
    const afterWindowOnly = store.record('session-window-race', {
      journalItems: [windowUpdatedJournalRow],
      turnId: 't-window-race'
    })
    expect(afterWindowOnly?.totalTokens).toBe(240)

    // A genuinely newer spend correction at t=2500 replaces the 240 reading even with a lower value.
    const corrected = store.record('session-window-race', {
      journalItems: [windowUpdatedJournalRow],
      turnId: 't-window-race',
      liveContextUsage: {
        used: {
          kind: 'estimate',
          capturedAt: 2_500,
          usage: {
            inputTokens: 150,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 30
          }
        },
        turnSpend: {
          inputTokens: 150,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
          outputTokens: 30
        },
        turnSpendCapturedAt: 2_500
      }
    })
    expect(corrected?.totalTokens).toBe(180)
  })

  it('clears retained anonymous __live__ spend when a settled baseline arrives even without a billable live reading', () => {
    const store = createSessionCumulativeUsageStore()

    // No baseline yet -> anonymous live reading is stored under __live__.
    const initial = store.record(
      'session-anon',
      {
        journalItems: [],
        liveContextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: 1_000,
            usage: {
              inputTokens: 100,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 20
            }
          }
        }
      },
      'e1'
    )
    expect(initial?.totalTokens).toBe(120)
    expect(initial?.turnsCounted).toBe(1)

    // While baseline is still absent, a report-only live reading keeps the anonymous fallback.
    const stillNoBaseline = store.record(
      'session-anon',
      {
        journalItems: [],
        liveContextUsage: {
          used: {
            kind: 'report',
            model: 'claude-sonnet',
            usedTokens: 10_000,
            windowTokens: 200_000,
            percentage: 5,
            categories: [],
            capturedAt: 1_500
          }
        }
      },
      'e1'
    )
    expect(stillNoBaseline?.totalTokens).toBe(120)
    expect(stillNoBaseline?.turnsCounted).toBe(1)

    // Once a settled baseline arrives with no billable live reading, __live__ must be dropped.
    const withBaseline = store.record(
      'session-anon',
      {
        journalItems: [],
        liveContextUsage: null,
        journalSpend: {
          settled: {
            totalTokens: 120,
            inputTokens: 100,
            outputTokens: 20,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            turnsCounted: 1
          },
          settledThroughSequence: 10,
          countedTurnIds: ['t1']
        }
      },
      'e1'
    )
    expect(withBaseline).toEqual({
      totalTokens: 120,
      inputTokens: 100,
      outputTokens: 20,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      turnsCounted: 1
    })
  })

  it('preserves observed spend when the baseline is omitted in the same epoch and resets across epoch changes', () => {
    const store = createSessionCumulativeUsageStore()
    const t1 = makeTurnItem(
      {
        turnId: 't1',
        state: 'completed',
        contextUsage: {
          turnSpend: {
            inputTokens: 100,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 20
          },
          turnSpendCapturedAt: 1_000
        }
      },
      10
    )

    expect(store.record('session-transient', { journalItems: [t1] }, 'epoch-a')?.totalTokens).toBe(
      120
    )

    // Transcript trims t1 and baseline covers it.
    expect(
      store.record(
        'session-transient',
        {
          journalItems: [],
          journalSpend: {
            settled: {
              totalTokens: 120,
              inputTokens: 100,
              outputTokens: 20,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
              turnsCounted: 1
            },
            settledThroughSequence: 10,
            countedTurnIds: ['t1']
          }
        },
        'epoch-a'
      )
    ).toEqual({
      totalTokens: 120,
      inputTokens: 100,
      outputTokens: 20,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      turnsCounted: 1
    })

    // Subsequent call in the same epoch omits journalSpend -> total must not disappear.
    expect(store.record('session-transient', { journalItems: [] }, 'epoch-a')).toEqual({
      totalTokens: 120,
      inputTokens: 100,
      outputTokens: 20,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      turnsCounted: 1
    })

    // Epoch change must drop both retained observations and the prior epoch's baseline.
    expect(store.record('session-transient', { journalItems: [] }, 'epoch-b')).toBeNull()
  })
})
