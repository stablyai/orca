import {
  isFinalAutomationRunStatus,
  runFailedBeforeDelivery,
  type AutomationRun
} from './automation-run'
import { MAX_START_ATTEMPTS } from '../scheduling/automation-start-retry'

export const MAX_AUTOMATION_RUNS_PER_AUTOMATION = 100
// Why: a polling precheck or a held Git lock repeats skipped rows, and any mail may add one; this share of the limit keeps those from evicting real runs.
const MAX_FREQUENT_SKIPS_PER_AUTOMATION = 10

function isNewerOrEqualRun(a: AutomationRun, b: AutomationRun): boolean {
  return a.createdAt !== b.createdAt ? a.createdAt > b.createdAt : a.scheduledFor >= b.scheduledFor
}

function isDeliveredRun(run: AutomationRun): boolean {
  return (
    run.status === 'completed' ||
    (run.status === 'dispatch_failed' && !runFailedBeforeDelivery(run))
  )
}

// Bound runs because every save serializes the whole blob (28.5MB once blocked flush for 210ms).
export function pruneAutomationRuns(
  runs: readonly AutomationRun[],
  maxPerAutomation: number = MAX_AUTOMATION_RUNS_PER_AUTOMATION
): AutomationRun[] {
  const kept = new Set<string>()
  const limit = Math.max(0, maxPerAutomation)
  for (const automationRuns of Map.groupBy(runs, (run) => run.automationId).values()) {
    // Exempt active runs and only the newest run per retained terminalPtyId so reused PTYs stay bounded.
    const newestByPty = new Map<string, AutomationRun>()
    for (const run of automationRuns) {
      if (!run.terminalPtyId) {
        continue
      }
      const prev = newestByPty.get(run.terminalPtyId)
      if (!prev || isNewerOrEqualRun(run, prev)) {
        newestByPty.set(run.terminalPtyId, run)
      }
    }
    const protectedIds = new Set<string>()
    for (const run of automationRuns) {
      if (!isFinalAutomationRunStatus(run.status)) {
        protectedIds.add(run.id)
      }
    }
    for (const run of newestByPty.values()) {
      protectedIds.add(run.id)
    }
    // Keep up to MAX_START_ATTEMPTS unrecovered non-manual pre-start failures and the newest
    // delivered manual recovery after them so heavy refusals cannot flip a wait before removal.
    let latestDeliveredAt = -Infinity
    for (const run of automationRuns) {
      if (run.trigger !== 'manual' && isDeliveredRun(run)) {
        latestDeliveredAt = Math.max(latestDeliveredAt, run.createdAt)
      }
    }
    const unrecoveredFailures = automationRuns
      .filter(
        (run) =>
          run.trigger !== 'manual' &&
          run.createdAt > latestDeliveredAt &&
          (run.retryableStartFailure === true || runFailedBeforeDelivery(run))
      )
      .sort((a, b) => b.createdAt - a.createdAt || b.scheduledFor - a.scheduledFor)
      .slice(0, MAX_START_ATTEMPTS)
    for (const run of unrecoveredFailures) {
      protectedIds.add(run.id)
    }
    const latestUnrecoveredFailureAt = unrecoveredFailures[0]?.createdAt
    if (latestUnrecoveredFailureAt !== undefined) {
      let latestDeliveredManual: AutomationRun | null = null
      for (const run of automationRuns) {
        if (
          run.trigger === 'manual' &&
          run.createdAt >= latestUnrecoveredFailureAt &&
          isDeliveredRun(run) &&
          (!latestDeliveredManual || isNewerOrEqualRun(run, latestDeliveredManual))
        ) {
          latestDeliveredManual = run
        }
      }
      if (latestDeliveredManual) {
        protectedIds.add(latestDeliveredManual.id)
      }
    }
    for (const id of protectedIds) {
      kept.add(id)
    }
    const remaining = Math.max(0, limit - protectedIds.size)
    if (remaining === 0) {
      continue
    }
    // Order by append createdAt then scheduledFor for stable same-millisecond eviction.
    const newestFirst = automationRuns
      .filter((run) => !protectedIds.has(run.id))
      .sort((a, b) => b.createdAt - a.createdAt || b.scheduledFor - a.scheduledFor)
    let nonProtectedKept = 0
    let skippedKept = 0
    for (const run of newestFirst) {
      if (nonProtectedKept >= remaining) {
        break
      }
      if (
        run.status === 'skipped_precheck' ||
        run.errorCode === 'mailSenderNotConfirmed' ||
        (run.status === 'skipped_unavailable' && run.retryableStartFailure === true)
      ) {
        if (skippedKept >= MAX_FREQUENT_SKIPS_PER_AUTOMATION) {
          continue
        }
        skippedKept += 1
      }
      kept.add(run.id)
      nonProtectedKept += 1
    }
  }

  // Survivors keep their original append order — callers index by position.
  return runs.filter((run) => kept.has(run.id))
}

/** Number legacy runs before pruning. Continue above retained maximums, never append positions: pre-runNumber downgrades can append blanks after pruned 101+ survivors and would reissue titles. */
export function backfillAutomationRunNumbers(runs: readonly AutomationRun[]): AutomationRun[] {
  const highestPerAutomation = new Map<string, number>()
  for (const run of runs) {
    if (run.runNumber !== undefined) {
      const highest = highestPerAutomation.get(run.automationId) ?? 0
      highestPerAutomation.set(run.automationId, Math.max(highest, run.runNumber))
    }
  }
  return runs.map((run) => {
    if (run.runNumber !== undefined) {
      return run
    }
    const runNumber = (highestPerAutomation.get(run.automationId) ?? 0) + 1
    highestPerAutomation.set(run.automationId, runNumber)
    return { ...run, runNumber }
  })
}

/** Next run number for one automation, given only the runs still retained. */
export function nextAutomationRunNumber(runsForAutomation: readonly AutomationRun[]): number {
  // Why: seed with the count so legacy runs that predate `runNumber` still advance.
  return (
    runsForAutomation.reduce(
      (n, run) => Math.max(n, run.runNumber ?? 0),
      runsForAutomation.length
    ) + 1
  )
}
