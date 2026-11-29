/** Orca's own sender for a chat worker's background-task wake: not the coordinator, and no new work. */
export const BACKGROUND_WAKE_SENDER = 'orca:background-tasks'

/** A background job's exit wake: Orca's sender, or the `orca-bg-wake` helper's name for it. */
export function isBackgroundWakeSender(from: string | undefined): boolean {
  return from === BACKGROUND_WAKE_SENDER || from === 'orca-bg-wake'
}
