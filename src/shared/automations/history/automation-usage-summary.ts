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
  /** Newest retained run's status, so list filters never fetch run history. Optional: older projections omit it. */
  lastRunStatus?: AutomationRunStatus | null
  lastRunErrorCode?: string
  /** When the latest run was an overlap skip, keep the preceding run's status for attention. */
  lastNonOverlapRunStatus?: AutomationRunStatus
  lastRunAt?: number | null
  /** The newest run's listed time (its scheduled slot); older projections omit it. */
  lastRunListedAt?: number | null
  /** The newest non-overlap run skipped setup because its branch setup differs from the approved one. */
  lastRunSetupSkipped?: true
  /** That skipped content, when the host recorded it. */
  lastRunSetupSkippedContent?: SetupTrustMismatch
}

function isNewerRun(run: AutomationRun, previous: AutomationRun | null): boolean {
  return (
    previous === null ||
    run.createdAt > previous.createdAt ||
    (run.createdAt === previous.createdAt && (run.runNumber ?? 0) >= (previous.runNumber ?? 0))
  )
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
  let latest: AutomationRun | null = null
  let latestNonOverlap: AutomationRun | null = null

  for (const run of runs) {
    if (isNewerRun(run, latest)) {
      latest = run
    }
    if (run.errorCode !== 'earlierRunActive' && isNewerRun(run, latestNonOverlap)) {
      latestNonOverlap = run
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
    lastRunStatus: latest?.status ?? null,
    ...(latest?.errorCode ? { lastRunErrorCode: latest.errorCode } : {}),
    ...(latest?.errorCode === 'earlierRunActive' && latestNonOverlap
      ? { lastNonOverlapRunStatus: latestNonOverlap.status }
      : {}),
    lastRunAt: latest ? getAutomationRunLastRunAt(latest) : null,
    lastRunListedAt: latest ? getAutomationRunListedAt(latest) : null,
    ...(latestNonOverlap?.setupSkippedReason === 'setup-changed'
      ? {
          lastRunSetupSkipped: true,
          ...(latestNonOverlap.setupSkippedContent
            ? { lastRunSetupSkippedContent: latestNonOverlap.setupSkippedContent }
            : {})
        }
      : {})
  }
}
