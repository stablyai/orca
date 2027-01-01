import { isFinalAutomationRunStatus, type AutomationRun } from './automation-run'

export const MAX_AUTOMATION_RUNS_PER_AUTOMATION = 100
export const MAX_ENDED_WAIT_RUNS = 100
export const ENDED_WAIT_RUN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
// Why: a polling precheck or a held Git lock repeats skipped rows, and any mail may add one; this share of the limit keeps those from evicting real runs.
const MAX_FREQUENT_SKIPS_PER_AUTOMATION = 10

function isNewerOrEqualRun(a: AutomationRun, b: AutomationRun): boolean {
  return a.createdAt !== b.createdAt ? a.createdAt > b.createdAt : a.scheduledFor >= b.scheduledFor
}

// Bound runs because every save serializes the whole blob (28.5MB once blocked flush for 210ms).
export function pruneAutomationRuns(
  runs: readonly AutomationRun[],
  maxPerAutomation: number = MAX_AUTOMATION_RUNS_PER_AUTOMATION,
  now: number = Date.now()
): AutomationRun[] {
  const endedWaitRuns: AutomationRun[] = []
  const livingRuns: AutomationRun[] = []
  for (const run of runs) {
    if (run.endedWait) {
      endedWaitRuns.push(run)
    } else {
      livingRuns.push(run)
    }
  }

  const kept = new Set<string>()
  const limit = Math.max(0, maxPerAutomation)
  for (const automationRuns of Map.groupBy(livingRuns, (run) => run.automationId).values()) {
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

  const keptEnded = new Set<string>()
  if (endedWaitRuns.length > 0) {
    const eligible = endedWaitRuns
      .filter((run) => {
        const endedAt = run.endedWait?.endedAt
        return (
          typeof endedAt === 'number' &&
          Number.isFinite(endedAt) &&
          now - endedAt <= ENDED_WAIT_RUN_RETENTION_MS
        )
      })
      .sort(
        (a, b) =>
          (b.endedWait?.endedAt ?? 0) - (a.endedWait?.endedAt ?? 0) ||
          b.createdAt - a.createdAt ||
          b.scheduledFor - a.scheduledFor
      )
    for (const run of eligible.slice(0, MAX_ENDED_WAIT_RUNS)) {
      keptEnded.add(run.id)
    }
  }

  // Survivors keep their original append order — callers index by position.
  return runs.filter((run) => (run.endedWait ? keptEnded.has(run.id) : kept.has(run.id)))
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
