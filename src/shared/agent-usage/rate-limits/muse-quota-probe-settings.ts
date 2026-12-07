import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { ProviderRateLimits } from './rate-limit-types'

export const MIN_MUSE_PROBE_INACTIVITY_MINUTES = 5
export const MAX_MUSE_PROBE_INACTIVITY_MINUTES = 1440
export const MIN_MUSE_PROBE_INTERVAL_MINUTES = 5
export const MAX_MUSE_PROBE_INTERVAL_MINUTES = 1440
export const MIN_MUSE_PROBE_COOLDOWN_MINUTES = 1
export const MAX_MUSE_PROBE_COOLDOWN_MINUTES = 1440
export const MIN_MUSE_PROBE_MAX_RETRIES = 0
export const MAX_MUSE_PROBE_MAX_RETRIES = 10

export type MuseQuotaProbeSettings = {
  /** Opt-in: disabled by default. Runs a minimal subscription model turn only when read-only usage is missing or stale. */
  enabled: boolean
  /** Age (minutes) of the last observed reading before it is considered stale after inactivity. */
  inactivityThresholdMinutes: number
  /** Minimum interval (minutes) between automatic quota probes for the same account. */
  probeIntervalMinutes: number
  /** Cooldown (minutes) after any probe attempt before another probe may start for the same account. */
  cooldownMinutes: number
  /** Maximum consecutive failed automatic probes before pausing automatic retries. */
  maxRetries: number
}

export type MuseQuotaProbeGlobalSettings = {
  /** Opt-in low-cost Muse quota refresh probe policy; disabled by default. */
  museQuotaProbe?: MuseQuotaProbeSettings
}

export const DEFAULT_MUSE_QUOTA_PROBE_SETTINGS: MuseQuotaProbeSettings = {
  enabled: false,
  inactivityThresholdMinutes: 60,
  probeIntervalMinutes: 30,
  cooldownMinutes: 15,
  maxRetries: 2
}

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

export function normalizeMuseQuotaProbeSettings(
  value?: Partial<MuseQuotaProbeSettings> | null
): MuseQuotaProbeSettings {
  return {
    enabled: value?.enabled === true,
    inactivityThresholdMinutes: clampInteger(
      value?.inactivityThresholdMinutes,
      DEFAULT_MUSE_QUOTA_PROBE_SETTINGS.inactivityThresholdMinutes,
      MIN_MUSE_PROBE_INACTIVITY_MINUTES,
      MAX_MUSE_PROBE_INACTIVITY_MINUTES
    ),
    probeIntervalMinutes: clampInteger(
      value?.probeIntervalMinutes,
      DEFAULT_MUSE_QUOTA_PROBE_SETTINGS.probeIntervalMinutes,
      MIN_MUSE_PROBE_INTERVAL_MINUTES,
      MAX_MUSE_PROBE_INTERVAL_MINUTES
    ),
    cooldownMinutes: clampInteger(
      value?.cooldownMinutes,
      DEFAULT_MUSE_QUOTA_PROBE_SETTINGS.cooldownMinutes,
      MIN_MUSE_PROBE_COOLDOWN_MINUTES,
      MAX_MUSE_PROBE_COOLDOWN_MINUTES
    ),
    maxRetries: clampInteger(
      value?.maxRetries,
      DEFAULT_MUSE_QUOTA_PROBE_SETTINGS.maxRetries,
      MIN_MUSE_PROBE_MAX_RETRIES,
      MAX_MUSE_PROBE_MAX_RETRIES
    )
  }
}

export const MuseQuotaProbeSettingsSchema = lazyZodSchema(() =>
  z
    .object({
      enabled: z.boolean(),
      inactivityThresholdMinutes: z
        .number()
        .int()
        .min(MIN_MUSE_PROBE_INACTIVITY_MINUTES)
        .max(MAX_MUSE_PROBE_INACTIVITY_MINUTES),
      probeIntervalMinutes: z
        .number()
        .int()
        .min(MIN_MUSE_PROBE_INTERVAL_MINUTES)
        .max(MAX_MUSE_PROBE_INTERVAL_MINUTES),
      cooldownMinutes: z
        .number()
        .int()
        .min(MIN_MUSE_PROBE_COOLDOWN_MINUTES)
        .max(MAX_MUSE_PROBE_COOLDOWN_MINUTES),
      maxRetries: z.number().int().min(MIN_MUSE_PROBE_MAX_RETRIES).max(MAX_MUSE_PROBE_MAX_RETRIES)
    })
    .strict()
)

export function isMuseQuotaReadingStale(
  reading: Pick<ProviderRateLimits, 'status' | 'session' | 'weekly' | 'usageMetadata'>,
  now: number,
  inactivityThresholdMinutes: number
): boolean {
  if (reading.status !== 'ok') {
    return false
  }
  const thresholdMs =
    clampInteger(
      inactivityThresholdMinutes,
      DEFAULT_MUSE_QUOTA_PROBE_SETTINGS.inactivityThresholdMinutes,
      MIN_MUSE_PROBE_INACTIVITY_MINUTES,
      MAX_MUSE_PROBE_INACTIVITY_MINUTES
    ) * 60_000
  const observedAtMs = reading.usageMetadata?.observedAtMs
  if (typeof observedAtMs === 'number' && Number.isFinite(observedAtMs) && observedAtMs > 0) {
    if (now - observedAtMs >= thresholdMs) {
      return true
    }
  }
  // An active non-zero window past its reset timestamp cannot describe the current window.
  const windows = [reading.session, reading.weekly]
  return windows.some(
    (window) =>
      window !== null &&
      window.usedPercent > 0 &&
      typeof window.resetsAt === 'number' &&
      Number.isFinite(window.resetsAt) &&
      window.resetsAt <= now
  )
}
