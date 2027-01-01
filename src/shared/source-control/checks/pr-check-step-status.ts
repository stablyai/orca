import type { PRCheckJob, PRCheckStep } from '../../github/checks/check-types'

export type StepOutcome = 'success' | 'failure' | 'skipped' | 'pending'

/** Whether a job or step needs a look; `action_required` counts here, unlike in classifyCheckOutcome. */
export function isFailedCheckState(state: string | null | undefined): boolean {
  return (
    state === 'failure' ||
    state === 'failed' ||
    state === 'action_required' ||
    state === 'cancelled' ||
    state === 'stale' ||
    state === 'startup_failure' ||
    state === 'timed_out'
  )
}

export function resolveStepOutcome(step: Pick<PRCheckStep, 'status' | 'conclusion'>): StepOutcome {
  const state = step.conclusion ?? step.status
  if (isFailedCheckState(state)) {
    return 'failure'
  }
  switch (state) {
    case 'success':
      return 'success'
    case 'skipped':
    case 'neutral':
      return 'skipped'
    case null:
    default:
      return 'pending'
  }
}

type JobStepBreakdown = {
  failed: PRCheckStep[]
  succeeded: PRCheckStep[]
  skipped: PRCheckStep[]
  pending: PRCheckStep[]
  total: number
}

export function summarizeJobSteps(job: Pick<PRCheckJob, 'steps'>): JobStepBreakdown {
  const breakdown: JobStepBreakdown = {
    failed: [],
    succeeded: [],
    skipped: [],
    pending: [],
    total: job.steps.length
  }
  for (const step of job.steps) {
    switch (resolveStepOutcome(step)) {
      case 'failure':
        breakdown.failed.push(step)
        break
      case 'success':
        breakdown.succeeded.push(step)
        break
      case 'skipped':
        breakdown.skipped.push(step)
        break
      case 'pending':
        breakdown.pending.push(step)
        break
    }
  }
  return breakdown
}
