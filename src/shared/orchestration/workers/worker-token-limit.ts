import { isPlainRecord } from '../../validation/plain-record'

/** Kept in a worker's start options; `used` counts every token since the start, cached input included. */
export type WorkerTokenLimit = { max: number; used: number; reached?: true }

function tokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

export function workerTokenLimit(startOptions: unknown): WorkerTokenLimit | undefined {
  const stored = isPlainRecord(startOptions) ? startOptions.tokenLimit : undefined
  if (!isPlainRecord(stored)) {
    return undefined
  }
  const max = tokenCount(stored.max)
  const used = tokenCount(stored.used)
  return max && used !== null
    ? { max, used, ...(stored.reached === true ? { reached: true } : {}) }
    : undefined
}

export function addWorkerTokens(limit: WorkerTokenLimit, tokens: number): WorkerTokenLimit {
  const used = Math.min(Number.MAX_SAFE_INTEGER, limit.used + tokens)
  return { max: limit.max, used, ...(used >= limit.max ? { reached: true } : {}) }
}
