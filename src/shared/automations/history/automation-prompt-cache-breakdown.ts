import type { Automation } from '../automation-definition'
import type { ReadonlyAutomationRun } from './automation-run'
import { summarizeAutomationPromptCache } from './automation-usage-summary'
import {
  promptCacheBreakdownRows,
  type PromptCacheBreakdownRow
} from '../../agent-usage/prompt-cache/prompt-cache-breakdown'

/** Hit rates per agent over each automation's retained runs; a bot's automations count as the bot's,
 *  as in the Automations report. Each automation is summarized alone, since resumes are per automation. */
export function automationPromptCacheBreakdownRows(
  automations: readonly Pick<Automation, 'id' | 'agentId' | 'bot'>[],
  runs: readonly ReadonlyAutomationRun[]
): PromptCacheBreakdownRow[] {
  const runsByAutomation = new Map<string, ReadonlyAutomationRun[]>()
  for (const run of runs) {
    const list = runsByAutomation.get(run.automationId)
    if (list) {
      list.push(run)
    } else {
      runsByAutomation.set(run.automationId, [run])
    }
  }
  return promptCacheBreakdownRows(
    automations.flatMap((automation) => {
      const automationRuns = runsByAutomation.get(automation.id)
      return automationRuns
        ? [
            {
              source: automation.bot ? ('bots' as const) : ('automations' as const),
              agent: automation.agentId,
              summary: summarizeAutomationPromptCache(automationRuns)
            }
          ]
        : []
    })
  )
}
