import { describe, expect, it } from 'vitest'
import type { AutomationRun, AutomationRunUsage } from '../../automations/history/automation-run'
import { summarizeAutomationRunUsage } from '../../automations/history/automation-usage-summary'
import { validateAutomationListResponse } from '../../automations/ownership/automation-list-response'
import { promptCacheHitRate, promptCacheTokens, promptCacheTokensSaved } from './prompt-cache-stats'

function usage(
  provider: 'claude' | 'codex',
  sessionId: string,
  tokens: { input: number; read: number; write: number | null }
): AutomationRunUsage {
  return {
    status: 'known',
    provider,
    model: null,
    inputTokens: tokens.input,
    outputTokens: 1_000,
    cacheReadTokens: tokens.read,
    cacheWriteTokens: tokens.write,
    reasoningOutputTokens: null,
    totalTokens: null,
    estimatedCostUsd: null,
    estimatedCostSource: null,
    providerSessionId: sessionId,
    attribution: 'provider_session_time_window',
    collectedAt: 0,
    unavailableReason: null,
    unavailableMessage: null
  }
}

function run(id: string, startedAt: number, runUsage: AutomationRunUsage): AutomationRun {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the summary reads only these fields.
  return {
    id,
    automationId: 'automation',
    status: 'completed',
    createdAt: startedAt,
    startedAt,
    usage: runUsage
  } as AutomationRun
}

describe('prompt cache tokens per provider', () => {
  it('counts cache reads and writes on top of Claude input, but inside Codex input', () => {
    // The same 100k-token prompt, 80k of it from cache, as each provider reports it.
    const claude = promptCacheTokens({
      provider: 'claude',
      inputTokens: 5_000,
      cacheReadTokens: 80_000,
      cacheWriteTokens: 15_000
    })
    const codex = promptCacheTokens({
      provider: 'codex',
      inputTokens: 100_000,
      cacheReadTokens: 80_000,
      cacheWriteTokens: null
    })
    expect(claude).toEqual({
      promptTokens: 100_000,
      cacheReadTokens: 80_000,
      cacheWriteTokens: 15_000
    })
    expect(codex).toEqual({ promptTokens: 100_000, cacheReadTokens: 80_000, cacheWriteTokens: 0 })
  })

  it('counts Grok like Claude and Antigravity without a cache-write meter', () => {
    const grok = promptCacheTokens({
      provider: 'grok',
      inputTokens: 5_000,
      cacheReadTokens: 80_000,
      cacheWriteTokens: 15_000
    })
    // agy's per-step input excludes cache reads; any write count it sends is not a meter.
    const antigravity = promptCacheTokens({
      provider: 'antigravity',
      inputTokens: 20_000,
      cacheReadTokens: 80_000,
      cacheWriteTokens: 7_000
    })
    expect(grok).toEqual({
      promptTokens: 100_000,
      cacheReadTokens: 80_000,
      cacheWriteTokens: 15_000
    })
    expect(antigravity).toEqual({
      promptTokens: 100_000,
      cacheReadTokens: 80_000,
      cacheWriteTokens: 0
    })
  })

  it('reports no numbers for a provider without a cache meter instead of a 0% hit rate', () => {
    expect(
      promptCacheTokens({
        provider: 'gemini',
        inputTokens: 90_000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0
      })
    ).toBeNull()
  })
})

describe('automation prompt cache summary', () => {
  it('splits first and resumed runs by provider session and leaves short runs out of the headline', () => {
    const summary = summarizeAutomationRunUsage([
      // Listed newest first: order must come from start time, not position.
      run(
        'resume',
        300,
        usage('claude', 'session-a', { input: 2_000, read: 95_000, write: 3_000 })
      ),
      run('short', 200, usage('codex', 'session-b', { input: 30_000, read: 10_000, write: null })),
      run(
        'first',
        100,
        usage('claude', 'session-a', { input: 10_000, read: 50_000, write: 40_000 })
      )
    ]).promptCache!

    expect(summary.first).toEqual({
      runs: 1,
      promptTokens: 100_000,
      cacheReadTokens: 50_000,
      cacheWriteTokens: 40_000
    })
    expect(summary.resumed).toEqual({
      runs: 1,
      promptTokens: 100_000,
      cacheReadTokens: 95_000,
      cacheWriteTokens: 3_000
    })
    expect(summary.short).toEqual({
      runs: 1,
      promptTokens: 30_000,
      cacheReadTokens: 10_000,
      cacheWriteTokens: 0
    })
    expect(promptCacheHitRate(summary.first)).toBe(0.5)
    expect(promptCacheHitRate(summary.resumed)).toBe(0.95)
    expect(promptCacheTokensSaved(summary)).toBe(145_000)
  })
})

describe('runs without cache numbers', () => {
  it('counts a run whose usage is unavailable as unknown, not as no run', () => {
    const unavailable: AutomationRunUsage = {
      ...usage('claude', 'session-x', { input: 0, read: 0, write: 0 }),
      status: 'unavailable',
      provider: null,
      inputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null
    }
    expect(summarizeAutomationRunUsage([run('unsupported', 100, unavailable)]).promptCache).toEqual(
      {
        first: { runs: 0, promptTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        resumed: { runs: 0, promptTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        short: { runs: 0, promptTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        unknownRuns: 1
      }
    )
  })
})

describe('resumed runs after retention', () => {
  it('keeps a run the collector saw continue a session as resumed once the first run is gone', () => {
    const continued = {
      ...usage('claude', 'session-a', { input: 2_000, read: 95_000, write: 3_000 })
    }
    const summary = summarizeAutomationRunUsage([
      run('only-retained', 300, { ...continued, continuedSession: true })
    ]).promptCache!
    expect(summary.resumed.runs).toBe(1)
    expect(summary.first.runs).toBe(0)
  })
})

describe('automation list usage summary from another host', () => {
  it('keeps the usage totals but drops a malformed or impossible prompt cache summary', () => {
    const totals = {
      knownRuns: 1,
      unavailableRuns: 0,
      inputTokens: 1,
      outputTokens: 1,
      cacheTokens: 1,
      reasoningOutputTokens: 0,
      totalTokens: 3,
      estimatedCostUsd: null
    }
    const result = validateAutomationListResponse(
      {
        automations: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
        items: [
          {
            automationId: 'a',
            selector: { kind: 'self' },
            usageSummary: { ...totals, promptCache: { first: { runs: -1 } } }
          },
          {
            automationId: 'c',
            selector: { kind: 'self' },
            // Cache reads beyond the prompt would show as a 200% hit rate.
            usageSummary: {
              ...totals,
              promptCache: {
                first: {
                  runs: 1,
                  promptTokens: 50_000,
                  cacheReadTokens: 100_000,
                  cacheWriteTokens: 0
                },
                resumed: { runs: 0, promptTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
                short: { runs: 0, promptTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
                unknownRuns: 0
              }
            }
          },
          {
            automationId: 'b',
            selector: { kind: 'self' },
            usageSummary: {
              ...totals,
              promptCache: {
                first: {
                  runs: 1,
                  promptTokens: 50_000,
                  cacheReadTokens: 40_000,
                  cacheWriteTokens: 0
                },
                resumed: { runs: 0, promptTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
                short: { runs: 0, promptTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
                unknownRuns: 0
              }
            }
          }
        ]
      },
      { kind: 'self' }
    )
    expect(result.ok).toBe(true)
    const items = result.ok ? result.result.items : []
    const byId = new Map(items.map((item) => [item.automationId, item.usageSummary]))
    expect(byId.get('a')).toEqual(totals)
    expect(byId.get('c')).toEqual(totals)
    expect(byId.get('b')?.promptCache?.first.cacheReadTokens).toBe(40_000)
  })
})
