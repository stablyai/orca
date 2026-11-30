/**
 * Orca's memory for the status bar, defined as the Resources panel's "Orca" owner. `collectedAt` is
 * when the sample was taken, not when it was answered; nothing past the age bound is shown.
 */
export type OrcaAppMemoryReading =
  | { state: 'measured'; bytes: number; collectedAt: number }
  | { state: 'unavailable' }

/** Older samples are not shown anywhere; the status bar hides its figure instead. */
export const ORCA_APP_MEMORY_MAX_AGE_MS = 10 * 60_000
