import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const DEFAULT_WORKER_NO_PROGRESS_MINUTES = 10
export const DEFAULT_WORKER_TOOL_QUIET_MINUTES = 15
export const MAX_WORKER_INACTIVITY_MINUTES = 120

export type WorkerInactivitySettings = {
  orchestrationWorkerNoProgressMinutes?: number
  orchestrationWorkerToolQuietMinutes?: number
}

const minutes = lazyZodSchema(() => z.number().int().min(1).max(MAX_WORKER_INACTIVITY_MINUTES))

export const WORKER_INACTIVITY_DEFAULTS = {
  orchestrationWorkerNoProgressMinutes: DEFAULT_WORKER_NO_PROGRESS_MINUTES,
  orchestrationWorkerToolQuietMinutes: DEFAULT_WORKER_TOOL_QUIET_MINUTES
}

export const WORKER_INACTIVITY_HOST_SETTINGS = {
  defaults: WORKER_INACTIVITY_DEFAULTS,
  shape: {
    orchestrationWorkerNoProgressMinutes: minutes,
    orchestrationWorkerToolQuietMinutes: minutes
  },
  keys: ['orchestrationWorkerNoProgressMinutes', 'orchestrationWorkerToolQuietMinutes'] as const
}
