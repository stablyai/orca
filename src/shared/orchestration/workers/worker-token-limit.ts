import type { AgentTokenSpend } from '../../agent-session/agent-token-spend'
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

/** The start options' `tokenLimit` after this use. `countedThrough` keeps how far each stream was
 *  counted, so output replayed after a restart is not counted again. */
export function spendWorkerTokenLimit(
  stored: unknown,
  { max, used: before }: WorkerTokenLimit,
  { tokens, sessionTotal = 0, from }: AgentTokenSpend
): WorkerTokenLimit & { countedThrough?: Record<string, unknown> } {
  const saved = isPlainRecord(stored) ? stored.countedThrough : undefined
  const countedThrough = isPlainRecord(saved) ? { ...saved } : {}
  const counted =
    from !== undefined && from.position <= (tokenCount(countedThrough[from.stream]) ?? -1)
  if (from && !counted) {
    countedThrough[from.stream] = from.position
  }
  // A limited worker's chat starts empty, so its session total is the worker's own.
  const used = Math.min(
    Number.MAX_SAFE_INTEGER,
    Math.max(before + (counted ? 0 : tokens), sessionTotal)
  )
  return {
    max,
    used,
    ...(used >= max ? { reached: true } : {}),
    ...(Object.keys(countedThrough).length ? { countedThrough } : {})
  }
}
