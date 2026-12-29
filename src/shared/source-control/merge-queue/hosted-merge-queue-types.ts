/** Provider-neutral merge queue shapes; GitHub is the only reader today. */
export type HostedMergeQueueEntryState =
  | 'waiting'
  | 'running'
  | 'mergeable'
  | 'unmergeable'
  | 'locked'

export type HostedMergeQueueEntry = {
  prNumber: number
  title: string
  url: string
  author: string | null
  position: number
  state: HostedMergeQueueEntryState
  etaSeconds: number | null
  enqueuedAt: string
  mine: boolean
  /** The commit the queue tests (the merge-group commit), whose checks are the entry's jobs. */
  testCommitSha: string | null
  checks: 'success' | 'failure' | 'pending' | null
}

export type HostedMergeQueueDeparture = {
  prNumber: number
  title: string
  url: string
  kind: 'merged' | 'removed'
  reason: string | null
  observedAt: number
}

export type HostedMergeQueueSnapshot = {
  branch: string
  queueUrl: string | null
  totalCount: number
  entries: HostedMergeQueueEntry[]
  departures: HostedMergeQueueDeparture[]
  readAt: number
  stale: boolean
}

export type HostedMergeQueueReadResult =
  | { status: 'ok'; snapshot: HostedMergeQueueSnapshot }
  | { status: 'no-queue' }
  | { status: 'unsupported' }
  | { status: 'error' }

export type HostedMergeQueueJob = {
  name: string
  status: 'queued' | 'in_progress' | 'completed'
  conclusion: string | null
  url: string | null
  checkRunId?: number
  workflowRunId?: number
  startedAt?: string
  completedAt?: string
}

export const MERGE_QUEUE_POLL_MS = { active: 45_000, idle: 300_000, noQueue: 900_000 } as const
