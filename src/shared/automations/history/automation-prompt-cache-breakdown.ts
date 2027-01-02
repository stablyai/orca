import type { Automation } from '../automation-definition'
import {
  isFinalAutomationRunStatus,
  type AutomationRun,
  type ReadonlyAutomationRun
} from './automation-run'
import {
  promptCacheTokens,
  summarizePromptCache,
  type PromptCacheRun,
  type PromptCacheSummary
} from '../../agent-usage/prompt-cache/prompt-cache-stats'
import {
  mergePromptCacheItems,
  promptCacheBreakdownRows,
  type PromptCacheBreakdownRow,
  type PromptCacheItem
} from '../../agent-usage/prompt-cache/prompt-cache-breakdown'

type AutomationRef = Pick<Automation, 'id' | 'name' | 'agentId' | 'bot'>

type Run = AutomationRun | ReadonlyAutomationRun

/** How long after a finished run its usage may still be collecting; past it, none is coming. */
const USAGE_COLLECTION_WINDOW_MS = 24 * 60 * 60_000

/** Each finished run with the provider its usage names (else the automation's agent). A run resumed
 *  when its collector saw it continue a provider session; otherwise when an earlier retained run used
 *  its session (retention can drop that earlier run, so the collector's word wins). A run whose usage
 *  is unavailable, or a completed run's not collected, counts as unknown, never as 0%; one still
 *  running is left out. */
function automationPromptCacheRuns(
  runs: readonly Run[],
  agentId: string | null
): { provider: string | null; run: PromptCacheRun }[] {
  const finished = runs
    // A skipped or failed run without usage ran no agent to measure, and one a bot handled in its
    // conversation turn is that turn's.
    .filter(
      (run) =>
        isFinalAutomationRunStatus(run.status) &&
        (run.usage || (run.status === 'completed' && !run.handledInTurn))
    )
    .sort((a, b) => (a.startedAt ?? a.createdAt) - (b.startedAt ?? b.createdAt))
  const seenSessions = new Set<string>()
  return finished.map((run) => {
    const usage = run.usage
    const provider = usage?.provider ?? agentId
    if (!usage || usage.status !== 'known') {
      return { provider, run: { resumed: false, tokens: null } }
    }
    const sessionId = usage.providerSessionId
    const resumed = usage.continuedSession ?? (sessionId !== null && seenSessions.has(sessionId))
    if (sessionId !== null) {
      seenSessions.add(sessionId)
    }
    return { provider, run: { resumed, tokens: promptCacheTokens(usage) } }
  })
}

/** One automation's hit rates over its retained runs. */
export function summarizeAutomationPromptCache(runs: readonly Run[]): PromptCacheSummary {
  return summarizePromptCache(automationPromptCacheRuns(runs, null).map(({ run }) => run))
}

/** Whether a run finished recently without its usage yet: collection runs after the run is stored. */
export function automationUsagePending(runs: readonly Run[], now: number): boolean {
  return runs.some(
    (run) =>
      run.status === 'completed' &&
      !run.usage &&
      // A run a bot handled in its conversation turn is never collected; that turn counts it.
      !run.handledInTurn &&
      (run.dispatchedAt ?? run.startedAt ?? run.createdAt) >= now - USAGE_COLLECTION_WINDOW_MS
  )
}

/** Each automation's hit rates per provider its runs recorded, so a run keeps its provider after the
 *  automation's agent changes. Resumes are classified per automation, across its providers. */
export function automationPromptCacheSummaries(
  automations: readonly AutomationRef[],
  runs: readonly ReadonlyAutomationRun[]
): { automation: AutomationRef; agent: string; summary: PromptCacheSummary }[] {
  const runsByAutomation = new Map<string, ReadonlyAutomationRun[]>()
  const botAutomations = new Set(automations.filter(({ bot }) => bot).map(({ id }) => id))
  for (const run of runs) {
    // A bot's run that continued its chat is already counted as that chat's turn.
    if (run.usage?.continuedSession && botAutomations.has(run.automationId)) {
      continue
    }
    const list = runsByAutomation.get(run.automationId)
    if (list) {
      list.push(run)
    } else {
      runsByAutomation.set(run.automationId, [run])
    }
  }
  return automations.flatMap((automation) => {
    const byProvider = new Map<string, PromptCacheRun[]>()
    for (const { provider, run } of automationPromptCacheRuns(
      runsByAutomation.get(automation.id) ?? [],
      automation.agentId
    )) {
      const agent = provider ?? automation.agentId
      const list = byProvider.get(agent)
      if (list) {
        list.push(run)
      } else {
        byProvider.set(agent, [run])
      }
    }
    return [...byProvider].map(([agent, providerRuns]) => ({
      automation,
      agent,
      summary: summarizePromptCache(providerRuns)
    }))
  })
}

/** Per agent; a bot's automations count as the bot's. */
export function automationPromptCacheBreakdownRows(
  summaries: ReturnType<typeof automationPromptCacheSummaries>
): PromptCacheBreakdownRow[] {
  return promptCacheBreakdownRows(
    summaries.map(({ automation, agent, summary }) => ({
      source: automation.bot ? ('bots' as const) : ('automations' as const),
      agent,
      summary
    }))
  )
}

/** One item per automation; a bot's automations make one item, named for the bot when it is known. */
export function automationPromptCacheItems(
  summaries: ReturnType<typeof automationPromptCacheSummaries>,
  botName: (botId: string) => string | null
): PromptCacheItem[] {
  return mergePromptCacheItems(
    summaries.map(({ automation, summary }) => {
      const botId = automation.bot?.botId
      return botId
        ? { kind: 'bot' as const, key: botId, label: botName(botId) ?? automation.name, summary }
        : { kind: 'automation' as const, key: automation.id, label: automation.name, summary }
    })
  )
}
