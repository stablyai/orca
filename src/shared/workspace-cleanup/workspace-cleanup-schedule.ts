export const WORKSPACE_CLEANUP_SCHEDULE_CAPABILITY = 'workspace-cleanup.schedule.v1' as const
export const WORKSPACE_CLEANUP_BACKGROUND_START_CAPABILITY =
  'workspace-cleanup.background-start.v1' as const

export type WorkspaceCleanupSchedule = {
  mode: 'hourly' | 'daily' | 'startup'
  /** Wall-clock time on the host that owns the workspaces. */
  dailyTime: string
  onlyWhenIdle: boolean
  idleMinutes: number
}

export type WorkspaceCleanupScheduleSettings = {
  workspaceCleanupSchedule?: WorkspaceCleanupSchedule
  /** Host-private cursor, including scheduled passes that found no matching workspace. */
  workspaceCleanupLastFinishedAt?: number
}

export type WorkspaceCleanupScheduleStatus = {
  schedule: WorkspaceCleanupSchedule
  idleSupported: boolean
  waitingFor: 'idle' | 'idle-unavailable' | null
  nextRunAt: number | null
}

export function normalizeWorkspaceCleanupSchedule(value: unknown): WorkspaceCleanupSchedule {
  const entry = typeof value === 'object' && value !== null ? value : {}
  const mode = 'mode' in entry ? entry.mode : undefined
  const time = 'dailyTime' in entry ? entry.dailyTime : undefined
  const minutes = 'idleMinutes' in entry ? entry.idleMinutes : undefined
  return {
    mode: mode === 'daily' || mode === 'startup' ? mode : 'hourly',
    dailyTime: typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : '03:00',
    onlyWhenIdle: 'onlyWhenIdle' in entry && entry.onlyWhenIdle === true,
    idleMinutes:
      typeof minutes === 'number' && Number.isFinite(minutes)
        ? Math.min(240, Math.max(1, Math.round(minutes)))
        : 10
  }
}

/** Missed days collapse into one due run; completed runs follow host-local calendar days, including DST. */
export function nextWorkspaceCleanupScheduleAt(args: {
  schedule: WorkspaceCleanupSchedule
  now: number
  lastFinishedAt: number
  startupAt: number
  startupComplete: boolean
}): number | null {
  const { schedule, now, lastFinishedAt, startupAt, startupComplete } = args
  if (schedule.mode === 'startup') {
    return startupComplete ? null : Math.max(now, startupAt + 120_000)
  }
  if (schedule.mode === 'hourly') {
    return Math.max(now, startupComplete ? lastFinishedAt + 3_600_000 : startupAt + 120_000)
  }
  const [hours, minutes] = schedule.dailyTime.split(':').map(Number)
  const today = new Date(now)
  today.setHours(hours, minutes, 0, 0)
  const previous = new Date(today)
  if (today.getTime() > now) {
    previous.setDate(previous.getDate() - 1)
  }
  if (lastFinishedAt > 0 && lastFinishedAt < previous.getTime()) {
    return now
  }
  if (today.getTime() <= now && lastFinishedAt < today.getTime()) {
    return now
  }
  if (today.getTime() <= now || lastFinishedAt >= today.getTime()) {
    today.setDate(today.getDate() + 1)
  }
  return today.getTime()
}
