export const WORKER_WAIT_DEFAULT_MS = 120_000
export const WORKER_WAIT_MAX_MS = 30 * 60_000

export function isWorkerResultRead(method: string, params: unknown): boolean {
  return (
    method === 'orchestration.workerRead' &&
    typeof params === 'object' &&
    params !== null &&
    'source' in params &&
    params.source === 'result'
  )
}

export type WorkerWaitResult = {
  runId: string
  taskId: string
  dispatchId: string
  state: string
  dispatchedAt: string | null
  completedAt: string | null
  outcome: 'succeeded' | 'failed' | null
  timedOut: boolean
  report: {
    messageId: string
    subject: string
    body: string
    createdAt: string
    reportPath: string | null
  } | null
  filesModified: string[] | null
  error: {
    code: 'worker_failed' | 'worker_stopped' | 'worker_abandoned' | 'worker_wait_timeout'
    message: string
  } | null
  output: { method: 'orchestration.workerRead'; params: { dispatch: string } }
}
