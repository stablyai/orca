import { describe, expect, it } from 'vitest'
import type { Automation } from '../../automations/automation-definition'
import type { AutomationRun, AutomationRunUsage } from '../../automations/history/automation-run'
import {
  automationPromptCacheSummaries,
  automationUsagePending,
  summarizeAutomationPromptCache
} from '../../automations/history/automation-prompt-cache-breakdown'
import { parsePromptCacheBreakdown } from './prompt-cache-breakdown'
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
    const summary = summarizeAutomationPromptCache([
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
    ])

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
    expect(summarizeAutomationPromptCache([run('unsupported', 100, unavailable)])).toEqual({
      first: { runs: 0, promptTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      resumed: { runs: 0, promptTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      short: { runs: 0, promptTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      unknownRuns: 1
    })
  })
})

describe('resumed runs after retention', () => {
  it('keeps a run the collector saw continue a session as resumed once the first run is gone', () => {
    const continued = {
      ...usage('claude', 'session-a', { input: 2_000, read: 95_000, write: 3_000 })
    }
    const summary = summarizeAutomationPromptCache([
      run('only-retained', 300, { ...continued, continuedSession: true })
    ])
    expect(summary.resumed.runs).toBe(1)
    expect(summary.first.runs).toBe(0)
  })
})

describe('prompt cache breakdown from another host', () => {
  it('drops a malformed or impossible summary and keeps the rest', () => {
    const empty = { runs: 0, promptTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
    const noRuns = { ...empty, promptTokens: 50_000, cacheReadTokens: 40_000 }
    const summary = (cacheReadTokens: number) => ({
      first: { runs: 1, promptTokens: 50_000, cacheReadTokens, cacheWriteTokens: 0 },
      resumed: empty,
      short: empty,
      unknownRuns: 0
    })
    const result = parsePromptCacheBreakdown({
      pending: true,
      rows: [
        { source: 'workers', agent: 'claude', summary: { first: { runs: -1 } } },
        // Cache reads beyond the prompt would show as a 200% hit rate.
        { source: 'bots', agent: 'codex', summary: summary(100_000) },
        // Tokens without a run to have sent them, and a fraction of a run.
        { source: 'bots', agent: 'grok', summary: { ...summary(0), resumed: noRuns } },
        { source: 'bots', agent: 'claude', summary: { ...summary(1), unknownRuns: 0.5 } },
        { source: 'elsewhere', agent: 'codex', summary: summary(1) },
        { source: 'automations', agent: 'claude', summary: summary(40_000) }
      ],
      items: [
        { kind: 'automation', key: 'a', label: 'Nightly', summary: summary(40_000) },
        { kind: 'bot', key: 'b', label: 7, summary: summary(1) }
      ]
    })
    expect(result).toEqual({
      pending: true,
      rows: [{ source: 'automations', agent: 'claude', summary: summary(40_000) }],
      items: [{ kind: 'automation', key: 'a', label: 'Nightly', summary: summary(40_000) }]
    })
  })
})

describe('automation prompt cache breakdown', () => {
  it('keeps each run under the provider it recorded, and counts an uncollected run as unknown', () => {
    const claude = usage('claude', 'session-a', { input: 10_000, read: 60_000, write: 0 })
    const runs = [
      run('claude-run', 100, claude),
      // The automation switched to Codex after this run; its usage still says Claude.
      { ...run('codex-run', 200, claude), usage: null },
      { ...run('running', 300, claude), status: 'dispatched' as const, usage: null }
    ]
    const automation = { id: 'automation', name: 'Nightly', agentId: 'codex' as const }
    const summaries = automationPromptCacheSummaries([automation], runs)
    expect(
      summaries.map(({ agent, summary }) => [agent, summary.first.runs, summary.unknownRuns])
    ).toEqual([
      ['claude', 1, 0],
      ['codex', 0, 1]
    ])
    // The completed run's usage is still being collected.
    expect(automationUsagePending(runs, 1_000)).toBe(true)
    expect(automationUsagePending(runs.slice(0, 1), 1_000)).toBe(false)
    // A run a bot handled in its turn gets no usage written, so nothing is pending for it.
    expect(automationUsagePending([{ ...runs[1], handledInTurn: true as const }], 1_000)).toBe(
      false
    )
    // Nor does it count as an unknown run: the turn it was handled in counts it.
    expect(
      summarizeAutomationPromptCache([{ ...runs[1], handledInTurn: true as const }, runs[1]])
        .unknownRuns
    ).toBe(1)
  })

  it("leaves a bot's run that continued its chat to the chat's turn, so its tokens count once", () => {
    const tokens = usage('claude', 'session-a', { input: 10_000, read: 60_000, write: 0 })
    const runs = [
      run('made-its-chat', 100, { ...tokens, continuedSession: false }),
      run('continued', 200, { ...tokens, continuedSession: true })
    ]
    const automation = { id: 'automation', name: 'Nightly', agentId: 'claude' as const }
    const counts = (bot?: Automation['bot']) =>
      automationPromptCacheSummaries([{ ...automation, bot }], runs).map(({ summary }) => [
        summary.first.runs,
        summary.resumed.runs
      ])
    expect(counts({ botId: 'bot-1', resultsTo: 'chat', runsIn: 'chat' })).toEqual([[1, 0]])
    expect(counts()).toEqual([[1, 1]])
  })
})
