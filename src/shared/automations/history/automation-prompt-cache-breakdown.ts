import type { Automation } from '../automation-definition'
import type { AutomationRun, ReadonlyAutomationRun } from './automation-run'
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

/** A run resumed when its collector saw it continue a provider session; otherwise when an earlier
 *  retained run used its session (retention can drop that earlier run, so the collector's word wins).
 *  A run whose usage is unavailable counts as unknown, never as 0%. */
function automationPromptCacheRuns(
  runs: readonly (AutomationRun | ReadonlyAutomationRun)[]
): PromptCacheRun[] {
  const collected = runs
    .filter((run) => run.usage)
    .sort((a, b) => (a.startedAt ?? a.createdAt) - (b.startedAt ?? b.createdAt))
  const seenSessions = new Set<string>()
  return collected.map((run) => {
    const usage = run.usage!
    if (usage.status !== 'known') {
      return { resumed: false, tokens: null }
    }
    const sessionId = usage.providerSessionId
    const resumed = usage.continuedSession ?? (sessionId !== null && seenSessions.has(sessionId))
    if (sessionId !== null) {
      seenSessions.add(sessionId)
    }
    return { resumed, tokens: promptCacheTokens(usage) }
  })
}

/** One automation's hit rates over its retained runs. */
export function summarizeAutomationPromptCache(
  runs: readonly (AutomationRun | ReadonlyAutomationRun)[]
): PromptCacheSummary {
  return summarizePromptCache(automationPromptCacheRuns(runs))
}

/** Each automation's hit rates over its retained runs, summarized alone since resumes are per automation. */
export function automationPromptCacheSummaries(
  automations: readonly AutomationRef[],
  runs: readonly ReadonlyAutomationRun[]
): { automation: AutomationRef; summary: PromptCacheSummary }[] {
  const runsByAutomation = new Map<string, ReadonlyAutomationRun[]>()
  for (const run of runs) {
    const list = runsByAutomation.get(run.automationId)
    if (list) {
      list.push(run)
    } else {
      runsByAutomation.set(run.automationId, [run])
    }
  }
  return automations.flatMap((automation) => {
    const automationRuns = runsByAutomation.get(automation.id)
    return automationRuns
      ? [{ automation, summary: summarizeAutomationPromptCache(automationRuns) }]
      : []
  })
}

/** Per agent; a bot's automations count as the bot's. */
export function automationPromptCacheBreakdownRows(
  summaries: ReturnType<typeof automationPromptCacheSummaries>
): PromptCacheBreakdownRow[] {
  return promptCacheBreakdownRows(
    summaries.map(({ automation, summary }) => ({
      source: automation.bot ? ('bots' as const) : ('automations' as const),
      agent: automation.agentId,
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
