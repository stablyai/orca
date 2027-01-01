export const CODEX_SESSION_WINDOW_MINUTES = 300
export const CODEX_WEEKLY_WINDOW_MINUTES = 10080
export const CODEX_MONTHLY_WINDOW_MINUTES = 43_200

// Older Codex bucket lengths drift by one minute; tolerate that without absorbing other durations.
export const CODEX_WINDOW_DURATION_TOLERANCE_MINUTES = 1

const CODEX_NOMINAL_WINDOW_MINUTES = [
  CODEX_SESSION_WINDOW_MINUTES,
  CODEX_WEEKLY_WINDOW_MINUTES,
  CODEX_MONTHLY_WINDOW_MINUTES
]

export function snapCodexWindowMinutes(minutes: number): number {
  return (
    CODEX_NOMINAL_WINDOW_MINUTES.find(
      (nominal) => Math.abs(minutes - nominal) <= CODEX_WINDOW_DURATION_TOLERANCE_MINUTES
    ) ?? minutes
  )
}
