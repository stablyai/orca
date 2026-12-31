import type { PRCheckDetail } from './check-types'

const conclusionMap: Record<string, PRCheckDetail['conclusion']> = {
  success: 'success',
  failure: 'failure',
  cancelled: 'cancelled',
  timed_out: 'timed_out',
  skipped: 'skipped',
  neutral: 'neutral',
  action_required: 'action_required',
  stale: 'failure',
  startup_failure: 'failure'
}

export function mapCheckRunRESTConclusion(
  status: string,
  conclusion: string | null
): PRCheckDetail['conclusion'] {
  if (status?.toLowerCase() !== 'completed') {
    return 'pending'
  }
  if (!conclusion) {
    return null
  }
  return conclusionMap[conclusion.toLowerCase()] ?? null
}

// Check run, commit status and gh pr checks states that are not finished yet.
export function isQueuedCheckState(s: string | undefined): boolean {
  return (
    s === 'PENDING' || s === 'QUEUED' || s === 'EXPECTED' || s === 'WAITING' || s === 'REQUESTED'
  )
}

export function mapCheckStatus(state: string): PRCheckDetail['status'] {
  const s = state?.toUpperCase()
  if (isQueuedCheckState(s)) {
    return 'queued'
  }
  if (s === 'IN_PROGRESS') {
    return 'in_progress'
  }
  return 'completed'
}
