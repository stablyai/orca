import {
  getAutomationRunLastRunAt,
  getAutomationRunListedAt,
  type AutomationRun,
  type AutomationRunStatus
} from './automation-run'
import type { SetupTrustMismatch } from '../../worktree/create-types'

export type AutomationUsageSummary = {
  knownRuns: number
  unavailableRuns: number
  inputTokens: number
  outputTokens: number
  cacheTokens: number
  reasoningOutputTokens: number
  totalTokens: number
  estimatedCostUsd: number | null
  /** Some runs' tokens have no price, so `estimatedCostUsd` leaves them out. Older projections omit it. */
  hasUnpricedModels?: true
  /** Newest retained run's status, so list filters never fetch run history. Optional: older projections omit it. */
  lastRunStatus?: AutomationRunStatus | null
  lastRunAt?: number | null
  /** The newest run's listed time (its scheduled slot); older projections omit it. */
  lastRunListedAt?: number | null
  /** The newest run skipped setup because its branch's setup differs from the approved one. */
  lastRunSetupSkipped?: true
  /** That skipped content, when the host recorded it. */
  lastRunSetupSkippedContent?: SetupTrustMismatch
}

/** Bounded aggregate over an authority's retained runs; never fetches history. */
export function summarizeAutomationRunUsage(
  runs: readonly AutomationRun[]
): AutomationUsageSummary {
  let knownRuns = 0
  let unavailableRuns = 0
  let inputTokens = 0
  let outputTokens = 0
  let cacheTokens = 0
  let reasoningOutputTokens = 0
  let totalTokens = 0
  let estimatedCostUsd = 0
  let hasKnownCost = false
  let hasUnpricedModels = false
  let latest: AutomationRun | null = null
  let latestListedAt = Number.NEGATIVE_INFINITY

  for (const run of runs) {
    const listedAt = getAutomationRunListedAt(run)
    if (
      !latest ||
      listedAt > latestListedAt ||
      (listedAt === latestListedAt && run.createdAt > latest.createdAt)
    ) {
      latest = run
      latestListedAt = listedAt
    }
    const usage = run.usage
    if (!usage || usage.status !== 'known') {
      unavailableRuns++
      continue
    }
    knownRuns++
    inputTokens += usage.inputTokens ?? 0
    outputTokens += usage.outputTokens ?? 0
    cacheTokens += (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
    reasoningOutputTokens += usage.reasoningOutputTokens ?? 0
    totalTokens += usage.totalTokens ?? 0
    if (usage.estimatedCostUsd !== null) {
      estimatedCostUsd += usage.estimatedCostUsd
      hasKnownCost = true
    }
    if (usage.hasUnpricedModels || (usage.estimatedCostUsd === null && usage.totalTokens)) {
      hasUnpricedModels = true
    }
  }

  return {
    knownRuns,
    unavailableRuns,
    inputTokens,
    outputTokens,
    cacheTokens,
    reasoningOutputTokens,
    totalTokens,
    estimatedCostUsd: hasKnownCost ? estimatedCostUsd : null,
    ...(hasUnpricedModels ? { hasUnpricedModels } : {}),
    lastRunStatus: latest?.status ?? null,
    lastRunAt: latest ? getAutomationRunLastRunAt(latest) : null,
    lastRunListedAt: latest ? getAutomationRunListedAt(latest) : null,
    ...(latest?.setupSkippedReason === 'setup-changed'
      ? {
          lastRunSetupSkipped: true,
          ...(latest.setupSkippedContent
            ? { lastRunSetupSkippedContent: latest.setupSkippedContent }
            : {})
        }
      : {})
  }
}
