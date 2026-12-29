import type { AutomationRunUsage } from './automation-run'

export type AutomationTokenBreakdown = {
  newInputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
}

/** Splits known runs' totals into parts that add up to them; null when any run's parts don't. */
export function getAutomationTokenBreakdown(
  usages: readonly (AutomationRunUsage | null | undefined)[]
): AutomationTokenBreakdown | null {
  const sum: AutomationTokenBreakdown = {
    newInputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0
  }
  let total = 0
  for (const usage of usages) {
    if (usage?.status !== 'known' || !usage.totalTokens) {
      continue
    }
    const cacheRead = usage.cacheReadTokens ?? 0
    const cacheWrite = usage.cacheWriteTokens ?? 0
    const output = usage.outputTokens ?? 0
    // Codex counts cached tokens inside its input; Claude reports them beside it.
    const newInput = (usage.inputTokens ?? 0) - (usage.provider === 'codex' ? cacheRead : 0)
    if (newInput < 0 || newInput + cacheRead + cacheWrite + output !== usage.totalTokens) {
      return null
    }
    sum.newInputTokens += newInput
    sum.cacheReadTokens += cacheRead
    sum.cacheWriteTokens += cacheWrite
    sum.outputTokens += output
    total += usage.totalTokens
  }
  return total > 0 ? sum : null
}
