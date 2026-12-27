import type { GlobalSettings } from './global-settings-types'

type PauseSettings = Partial<
  Pick<GlobalSettings, 'newWorkPausedAt' | 'nativeChatResumeWorkOnRestart'>
>

export type NewWorkPauseStatus = {
  pausedAt: number | null
  running: string[]
  /** Work this host could not count; while any is listed, it never calls itself quiet. */
  unknown: string[]
  heldAutomations: { name: string; dueAt: number }[]
}

export type NewWorkResumeResult = { pausedAt: number | null; happened: string[] }

export const NEW_WORK_PAUSED_REASON =
  'New work is paused on this Orca host. Only a person lifts the pause, with `orca host resume`.'
export const NEW_WORK_REFUSED = `${NEW_WORK_PAUSED_REASON} Do not retry or wait for it: end your turn and tell the user. No effects were applied.`

/** When a person paused new work on this host; null while it takes new work. */
export function newWorkPausedAt(settings: PauseSettings | null | undefined): number | null {
  return settings?.newWorkPausedAt ?? null
}

export function isNewWorkPaused(settings: PauseSettings | null | undefined): boolean {
  return newWorkPausedAt(settings) !== null
}

/** Resume work on restart, which acts as off while new work is paused. */
export function resumesWorkOnRestart(settings: PauseSettings | null | undefined): boolean {
  return settings?.nativeChatResumeWorkOnRestart === true && !isNewWorkPaused(settings)
}

export function normalizeNewWorkPausedAt(value: unknown): number | null {
  if (value === undefined || value === null) {
    return null
  }
  // A Date beyond this range throws when the pause is shown.
  if (typeof value === 'number' && value > 0 && value <= 8.64e15) {
    return value
  }
  console.warn('[new-work-pause] the saved pause is unreadable, so this host takes new work')
  return null
}
