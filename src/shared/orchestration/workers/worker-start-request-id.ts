function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Reads the durable worker-start mutation/prompt request ID from worker state, never prompt text. */
export function readWorkerStartRequestId(worker: {
  requestId?: unknown
  effects?: unknown
  startOptions?: unknown
}): string | undefined {
  const direct = nonEmptyString(worker.requestId)
  if (direct) {
    return direct
  }
  if (Array.isArray(worker.effects)) {
    for (let i = worker.effects.length - 1; i >= 0; i -= 1) {
      const effect = worker.effects[i]
      if (isRecord(effect) && effect.kind === 'dispatch_input') {
        const requestId = nonEmptyString(effect.requestId)
        if (requestId) {
          return requestId
        }
      }
    }
  }
  return isRecord(worker.startOptions) ? nonEmptyString(worker.startOptions.requestId) : undefined
}
