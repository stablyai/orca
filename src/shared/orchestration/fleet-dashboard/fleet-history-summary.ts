import type {
  FleetHistory,
  FleetHistoryPod,
  FleetHistoryWork,
  FleetWorkOutcome
} from './fleet-history-contract'
import type { FleetTranslate } from './fleet-dashboard-text'

const HOUR_MS = 3_600_000
export const FLEET_ACTIVITY_HOURS = 24

export type FleetHistoryScope =
  | { kind: 'host'; environmentId: string }
  | { kind: 'pool'; pool: string }

export type FleetHistorySummary = {
  jobsToday: number
  busyMsToday: number
  failuresToday: number
  /** Busy minutes per hour over the last 24 h, oldest first (parallel work adds up). */
  hourly: number[]
  /** Per hour of the strip, whether a job that ended in it failed. */
  failedHourly: boolean[]
  /** Jobs and failures that ended within the strip's hours, and the newest end time in it. */
  stripJobs: number
  stripFailures: number
  lastEndedMs: number | null
}

export function fleetHistoryWorkIn(
  history: FleetHistory | null,
  scope: FleetHistoryScope
): FleetHistoryWork[] {
  if (!history) {
    return []
  }
  return history.work.filter((work) =>
    scope.kind === 'host'
      ? work.place.environmentId === scope.environmentId
      : work.place.pool === scope.pool
  )
}

export function fleetHistoryPodsIn(history: FleetHistory | null, pool: string): FleetHistoryPod[] {
  return history ? history.pods.filter((pod) => pod.pool === pool) : []
}

function span(work: FleetHistoryWork): [number, number] | null {
  const start = work.startedAt ? Date.parse(work.startedAt) : Number.NaN
  const end = work.endedAt ? Date.parse(work.endedAt) : Number.NaN
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? [start, end] : null
}

function overlap(a: [number, number], from: number, to: number): number {
  return Math.max(0, Math.min(a[1], to) - Math.max(a[0], from))
}

/** Today's counts from local midnight, and the per-hour activity strip of the last 24 h. */
export function fleetHistorySummary(
  work: readonly FleetHistoryWork[],
  nowMs: number
): FleetHistorySummary {
  const midnight = new Date(nowMs)
  midnight.setHours(0, 0, 0, 0)
  const dayStart = midnight.getTime()
  const stripStart = Math.floor(nowMs / HOUR_MS) * HOUR_MS - (FLEET_ACTIVITY_HOURS - 1) * HOUR_MS
  const hourly = Array.from({ length: FLEET_ACTIVITY_HOURS }, () => 0)
  const failedHourly = Array.from({ length: FLEET_ACTIVITY_HOURS }, () => false)
  let jobsToday = 0
  let busyMsToday = 0
  let failuresToday = 0
  let stripJobs = 0
  let stripFailures = 0
  let lastEndedMs: number | null = null
  for (const item of work) {
    const range = span(item)
    const endedAt = item.endedAt ? Date.parse(item.endedAt) : Number.NaN
    if (Number.isFinite(endedAt) && endedAt >= dayStart) {
      jobsToday += 1
      failuresToday += item.outcome === 'failed' ? 1 : 0
    }
    const endHour = Math.floor((endedAt - stripStart) / HOUR_MS)
    if (endHour >= 0 && endHour < FLEET_ACTIVITY_HOURS) {
      stripJobs += 1
      lastEndedMs = Math.max(lastEndedMs ?? endedAt, endedAt)
      if (item.outcome === 'failed') {
        stripFailures += 1
        failedHourly[endHour] = true
      }
    }
    if (!range) {
      continue
    }
    busyMsToday += overlap(range, dayStart, nowMs)
    hourly.forEach((_, index) => {
      const from = stripStart + index * HOUR_MS
      hourly[index] += overlap(range, from, from + HOUR_MS) / 60_000
    })
  }
  return {
    jobsToday,
    busyMsToday,
    failuresToday,
    hourly: hourly.map((m) => Math.round(m)),
    failedHourly,
    stripJobs,
    stripFailures,
    lastEndedMs
  }
}

export function fleetDurationText(t: FleetTranslate, ms: number): string {
  const minutes = Math.round(ms / 60_000)
  if (ms <= 0) {
    return t('fleet.worker.minutes', '{{n}} min', { n: 0 })
  }
  if (minutes < 1) {
    return t('fleet.history.underMinute', 'under 1 min')
  }
  if (minutes < 60) {
    return t('fleet.worker.minutes', '{{n}} min', { n: minutes })
  }
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0
    ? t('fleet.worker.hours', '{{n}} h', { n: hours })
    : t('fleet.history.hoursMinutes', '{{h}} h {{m}} min', { h: hours, m: rest })
}

export function fleetWorkDurationText(t: FleetTranslate, work: FleetHistoryWork): string {
  const range = span(work)
  return range
    ? fleetDurationText(t, range[1] - range[0])
    : t('fleet.notAvailable', 'not available')
}

export function fleetSummaryText(t: FleetTranslate, summary: FleetHistorySummary): string {
  return [
    t('fleet.history.jobsToday', 'jobs today: {{n}}', { n: summary.jobsToday }),
    t('fleet.history.busyToday', 'busy {{time}}', {
      time: fleetDurationText(t, summary.busyMsToday)
    }),
    t('fleet.history.failuresToday', 'failed: {{n}}', { n: summary.failuresToday })
  ].join(' · ')
}

export function fleetOutcomeLabel(t: FleetTranslate, outcome: FleetWorkOutcome): string {
  switch (outcome) {
    case 'done':
      return t('fleet.history.outcome.done', 'done')
    case 'failed':
      return t('fleet.history.outcome.failed', 'failed')
    case 'stopped':
      return t('fleet.history.outcome.stopped', 'stopped')
    case 'moved':
      return t('fleet.history.outcome.moved', 'moved')
  }
}

export function fleetPodChangeText(t: FleetTranslate, pod: FleetHistoryPod): string {
  const name = pod.pod ?? t('fleet.history.aPod', 'a pod')
  switch (pod.change) {
    case 'created':
      return t('fleet.history.pod.created', '{{name}} started', { name })
    case 'deleted':
      return t('fleet.history.pod.deleted', '{{name}} removed', { name })
    case 'failed':
      return t('fleet.history.pod.failed', '{{name}} failed', { name })
    case 'suspended':
      return t('fleet.history.pod.suspended', '{{name}} suspended', { name })
    case 'resumed':
      return t('fleet.history.pod.resumed', '{{name}} resumed', { name })
  }
}

/** Where a worker ran, in words: this computer, a paired host, or a pool's pod. */
export function fleetPlaceText(
  t: FleetTranslate,
  work: FleetHistoryWork,
  selfName: string | null
): string {
  const { place } = work
  if (place.environmentId === 'local') {
    return selfName ?? t('fleet.history.thisComputer', 'this computer')
  }
  const name = place.name ?? place.environmentId
  return place.pool
    ? t('fleet.history.poolPod', 'pool {{pool}}, pod {{name}}', { pool: place.pool, name })
    : name
}
