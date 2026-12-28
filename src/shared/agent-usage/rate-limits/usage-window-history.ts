import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** One reading of a window's used percent, stamped with the provider's own reading time. */
export type UsageHistorySample = { at: number; usedPercent: number }

/** The current instance of one rate-limit window: a reset starts a new series. */
export type UsageWindowHistory = {
  resetsAt: number | null
  windowMinutes: number
  samples: UsageHistorySample[]
}

/** Keyed by `${providerKey}:${windowId}`, e.g. `claude:weekly` or `codex:session`. */
export type UsageHistoryByWindow = Record<string, UsageWindowHistory>

const UsageWindowHistorySchema = lazyZodSchema(() =>
  z.object({
    resetsAt: z.number().finite().nullable(),
    windowMinutes: z.number().finite().positive(),
    samples: z.array(z.object({ at: z.number().finite(), usedPercent: z.number().finite() }))
  })
)

/** Persisted or streamed history; a malformed series is dropped rather than failing the rest. */
export function parseUsageHistory(raw: unknown): UsageHistoryByWindow {
  const record = z.record(z.string(), z.unknown()).safeParse(raw)
  if (!record.success) {
    return {}
  }
  const history: UsageHistoryByWindow = {}
  for (const [key, value] of Object.entries(record.data)) {
    const series = UsageWindowHistorySchema.safeParse(value)
    if (series.success) {
      history[key] = series.data
    }
  }
  return history
}

export type UsageWindowKind = 'session' | 'weekly' | 'fableWeekly' | 'monthly' | 'bucket'

export type UsageWindowSlot<W> = {
  id: string
  kind: UsageWindowKind
  /** A bucket's own name; null for the standard windows. */
  name: string | null
  window: W
}

type WindowedLimits<W> = {
  session?: W | null
  weekly?: W | null
  fableWeekly?: W | null
  monthly?: W | null
  buckets?: readonly (W & { name: string })[]
}

/** A provider's windows with stable ids; the desktop's history keys and mobile's rows share them. */
export function listUsageWindowSlots<W>(limits: WindowedLimits<W>): UsageWindowSlot<W>[] {
  const standard = (['session', 'weekly', 'fableWeekly', 'monthly'] as const).flatMap((kind) => {
    const window = limits[kind]
    return window ? [{ id: kind, kind, name: null, window }] : []
  })
  const buckets = (limits.buckets ?? []).map((bucket, index) => ({
    id: `bucket:${index}:${bucket.name}`,
    kind: 'bucket' as const,
    name: bucket.name,
    window: bucket
  }))
  return [...standard, ...buckets]
}

export function usageHistoryKey(provider: string, windowId: string): string {
  return `${provider}:${windowId}`
}
