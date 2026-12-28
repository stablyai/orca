// Derives the five-stage fields (phases/precheckState/artifact/verifyState/delivery/failureStage)
// for a run update. Pure: callers pass the previous run, the dispatch result and the run as it
// will be stored, and get back only the lifecycle fields to merge. Old records simply lack the
// fields; nothing here rewrites history.
import {
  isFinalAutomationRunStatus,
  type AutomationDispatchResult,
  type AutomationPrecheckRunState,
  type AutomationRun,
  type AutomationRunDelivery,
  type AutomationRunFailureStage,
  type AutomationRunPhases,
  type AutomationRunPhaseName
} from './automation-run'
import { didAutomationPrecheckPass } from '../launch/automation-precheck'

export type AutomationRunLifecycleFields = Pick<
  AutomationRun,
  'phases' | 'precheckState' | 'artifact' | 'verifyState' | 'delivery' | 'failureStage'
>

/** Precheck gate state recorded when a run row is created; a scheduled run on a precheck
 *  automation starts as `not_run` and the launch overwrites it with the real outcome. */
export function initialAutomationPrecheckState(
  automation: { precheck: unknown },
  trigger: AutomationRun['trigger']
): AutomationPrecheckRunState {
  return automation.precheck && trigger === 'scheduled' ? 'not_run' : 'not_applicable'
}

/** The stage a final non-completed run stopped at, from what the run recorded. */
export function automationRunFailureStage(
  run: Pick<
    AutomationRun,
    'status' | 'precheckState' | 'verifyState' | 'delivery' | 'phases' | 'trigger'
  >
): AutomationRunFailureStage | undefined {
  if (run.status === 'completed') {
    return undefined
  }
  if (run.status === 'skipped_precheck' || run.precheckState === 'ran_fail') {
    return 'precheck'
  }
  // A failed artifact check stops the run before its result may be delivered.
  if (run.verifyState === 'failed') {
    return 'verify'
  }
  if (run.status === 'dispatch_failed') {
    // A delivery record means the run reached the delivery stage; its state may have been
    // repaired by a later redelivery while the status stays dispatch_failed.
    if (run.delivery) {
      return 'delivery'
    }
    return run.phases?.executing ? 'executing' : 'scheduled'
  }
  return 'scheduled'
}

export function automationRunLifecycleFields(
  previous: AutomationRun | undefined,
  result: AutomationDispatchResult,
  next: AutomationRun,
  now: number
): AutomationRunLifecycleFields {
  const phases: AutomationRunPhases = { ...previous?.phases }
  const mark = (name: AutomationRunPhaseName, at: number, detail?: string): void => {
    if (!phases[name]) {
      phases[name] = { at, ...(detail ? { detail } : {}) }
    }
  }
  mark('scheduled', previous?.createdAt ?? now, next.trigger)

  // Precheck: an explicit result wins; otherwise a stored precheck result implies pass/skip.
  let precheckState = result.precheckState ?? previous?.precheckState
  const precheckResult =
    result.precheckResult !== undefined ? result.precheckResult : previous?.precheckResult
  if (precheckResult) {
    const passed = didAutomationPrecheckPass(precheckResult)
    precheckState = passed ? 'ran_pass' : 'ran_skip'
    mark(
      'precheck',
      precheckResult.completedAt,
      passed
        ? 'exit 0'
        : precheckResult.timedOut
          ? 'timeout'
          : `exit ${precheckResult.exitCode ?? '?'}`
    )
  } else if (
    precheckState === 'ran_pass' ||
    precheckState === 'ran_skip' ||
    precheckState === 'ran_fail'
  ) {
    mark('precheck', now, precheckState)
  }

  // Executing: the dispatch acknowledgement is the earliest durable "agent has it" signal.
  if (next.status === 'dispatched') {
    mark('executing', next.dispatchedAt ?? now)
  }

  // Artifact: any stored output snapshot is the artifact; a completed run with none records 'none'.
  let artifact = previous?.artifact
  if (next.outputSnapshot) {
    artifact = {
      kind: 'output_snapshot',
      capturedAt: next.outputSnapshot.capturedAt
    }
    mark('artifact', next.outputSnapshot.capturedAt)
  } else if (!artifact && isFinalAutomationRunStatus(next.status) && next.status === 'completed') {
    artifact = { kind: 'none', capturedAt: now }
    mark('artifact', now, 'none')
  }

  // Verify: reached only at a final status. A recorded artifact check result decides; without
  // one, a captured artifact stays 'unverified' because nothing proved the business artifact.
  let verifyState = previous?.verifyState
  const checkResult = next.artifactCheckResult ?? undefined
  const wasFinal = previous !== undefined && isFinalAutomationRunStatus(previous.status)
  if (isFinalAutomationRunStatus(next.status) && (!wasFinal || verifyState === undefined)) {
    verifyState = checkResult
      ? didAutomationPrecheckPass(checkResult)
        ? 'passed'
        : 'failed'
      : artifact?.kind === 'output_snapshot'
        ? 'unverified'
        : 'not_applicable'
    mark('verify', checkResult?.completedAt ?? now, verifyState)
  }

  // Delivery is a state, not an event: the mark tracks the latest record (a redelivery moves it).
  const delivery: AutomationRunDelivery | undefined =
    result.delivery ?? previous?.delivery ?? undefined
  if (delivery) {
    phases.delivery = { at: delivery.at, detail: delivery.state }
  }

  const failureStage = automationRunFailureStage({
    status: next.status,
    precheckState,
    verifyState,
    delivery,
    phases,
    trigger: next.trigger
  })

  return {
    phases: Object.keys(phases).length > 0 ? phases : undefined,
    precheckState,
    artifact,
    verifyState,
    delivery,
    failureStage
  }
}

// --- Consecutive-failure breaker ---------------------------------------------------------

/** Scheduled runs pause after this many consecutive dispatch failures until a run succeeds. */
export const CONSECUTIVE_AUTOMATION_RUN_FAILURE_LIMIT = 2

/** The errorCode on the folded skip rows the breaker writes; also the alert-dedup marker. */
export const AUTOMATION_RUN_FAILURES_MUTED_CODE = 'consecutiveRunFailures'

export function isAutomationRunFailuresMutedSkip(
  run: Pick<AutomationRun, 'status' | 'errorCode'>
): boolean {
  return (
    run.status === 'skipped_unavailable' && run.errorCode === AUTOMATION_RUN_FAILURES_MUTED_CODE
  )
}

/** Newest-first run list → how many dispatch_failed runs sit on top of the last success. Only a
 *  completed run resets the streak: skips (precheck, unavailable, missed, muted) neither extend
 *  nor clear it, so a muted automation stays muted until a run actually succeeds. A retryable
 *  start failure is transparent too: the bounded start retry owns it, so it neither mutes the
 *  schedule early nor counts toward the streak. */
export function consecutiveAutomationRunFailures(
  runs: readonly Pick<AutomationRun, 'status' | 'errorCode' | 'retryableStartFailure'>[]
): number {
  let count = 0
  for (const run of runs) {
    if (
      isAutomationRunFailuresMutedSkip(run) ||
      run.status === 'completed' ||
      run.retryableStartFailure === true
    ) {
      if (run.status === 'completed') {
        break
      }
      continue
    }
    if (run.status === 'dispatch_failed') {
      count += 1
    }
  }
  return count
}
