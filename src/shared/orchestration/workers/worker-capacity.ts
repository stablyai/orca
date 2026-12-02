/** The most supervised workers this host runs at once, as stored in its own settings. */
export type OrchestrationWorkerCapacitySettings = {
  /** Live workers on this host, every project together; absent means no limit. */
  maxLive?: number
  /** Live workers per project, by repo ID; a project absent here has only the host limit. */
  perRepo?: Record<string, number>
}

export type WorkerCapacityGlobalSettings = {
  /** Absent means no limit. Set with `orca orchestration capacity-set`. */
  orchestrationWorkerCapacity?: OrchestrationWorkerCapacitySettings
}

/** The limits a worker-start checks; null when none is set, so the start reads nothing more. */
export type WorkerCapacityLimits = {
  maxLive: number | null
  perRepo: Readonly<Record<string, number>>
}

export const WORKER_CAPACITY_EXCEEDED_CODE = 'capacity_exceeded'

/** `orca orchestration` exits with this when a start is refused for capacity, so a script can wait and retry. */
export const WORKER_CAPACITY_EXCEEDED_EXIT_CODE = 4

function isLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** Malformed stored values are dropped, never read as zero: a bad file must not stop every start. */
export function resolveWorkerCapacityLimits(
  settings: OrchestrationWorkerCapacitySettings | null | undefined
): WorkerCapacityLimits | null {
  const maxLive = isLimit(settings?.maxLive) ? settings.maxLive : null
  const perRepo = Object.fromEntries(
    Object.entries(settings?.perRepo ?? {}).filter((entry): entry is [string, number] =>
      isLimit(entry[1])
    )
  )
  return maxLive === null && Object.keys(perRepo).length === 0 ? null : { maxLive, perRepo }
}

/** The settings after one change: `max` null removes that limit. */
export function withWorkerCapacityLimit(
  settings: OrchestrationWorkerCapacitySettings | null | undefined,
  change: { repoId?: string; max: number | null }
): OrchestrationWorkerCapacitySettings {
  const current = resolveWorkerCapacityLimits(settings) ?? { maxLive: null, perRepo: {} }
  const perRepo: Record<string, number> = { ...current.perRepo }
  let maxLive = current.maxLive
  if (change.repoId === undefined) {
    maxLive = change.max
  } else if (change.max === null) {
    delete perRepo[change.repoId]
  } else {
    perRepo[change.repoId] = change.max
  }
  return {
    ...(maxLive === null ? {} : { maxLive }),
    ...(Object.keys(perRepo).length > 0 ? { perRepo } : {})
  }
}
