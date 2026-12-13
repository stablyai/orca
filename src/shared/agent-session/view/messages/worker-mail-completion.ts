import type { OrchestrationMailMessage } from '../../journal/agent-session-message-source'

export type WorkerMailCompletion = Readonly<{
  dispatchId: string
  taskId: string
  runId: string
  from: string
  outcome: 'succeeded' | 'failed'
}>

export function parseWorkerMailPayload(
  type: string | null,
  payload: string | null,
  member: OrchestrationMailMessage,
  exact = false
): WorkerMailCompletion | undefined {
  if (type !== 'worker_done' || !payload) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(payload)
    if (
      parsed &&
      typeof parsed === 'object' &&
      (!exact || Object.keys(parsed).length === 3) &&
      'dispatchId' in parsed &&
      typeof parsed.dispatchId === 'string' &&
      parsed.dispatchId &&
      'taskId' in parsed &&
      typeof parsed.taskId === 'string' &&
      parsed.taskId &&
      'outcome' in parsed &&
      (parsed.outcome === 'succeeded' || parsed.outcome === 'failed')
    ) {
      return {
        dispatchId: parsed.dispatchId,
        taskId: parsed.taskId,
        runId: member.runId,
        from: member.from,
        outcome: parsed.outcome
      }
    }
  } catch {
    return undefined
  }
  return undefined
}
