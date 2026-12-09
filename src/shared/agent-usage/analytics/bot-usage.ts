import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const day = lazyZodSchema(() =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((value) => {
      const date = new Date(`${value}T00:00:00Z`)
      return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
    }, 'Expected a valid calendar date (YYYY-MM-DD)')
)

export const BotUsageParams = lazyZodSchema(() =>
  z
    .object({
      botId: z.string().min(1).max(512).optional(),
      callerSessionId: z.string().max(512).optional(),
      from: day,
      to: day
    })
    .refine((value) => value.from <= value.to, 'from must be on or before to')
)

export const BotUsageQuery = lazyZodSchema(() =>
  z
    .object({
      from: day,
      to: day,
      excludedSessionIds: z.array(z.string().min(1).max(512)).max(20_000).default([]),
      claims: z
        .array(
          z.object({
            sessionId: z.string().min(1).max(512),
            entityId: z.string().min(1).max(512),
            chatId: z.string().max(512).nullable(),
            kind: z.enum(['chat', 'worker', 'background'])
          })
        )
        .max(20_000)
    })
    .refine((value) => value.from <= value.to, 'from must be on or before to')
)

export type BotUsageQueryInput = z.infer<typeof BotUsageQuery>
export type BotUsageCounts = {
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  /** A subset of outputTokens; null when the provider does not report it separately. */
  reasoningOutputTokens: number | null
  totalTokens: number
  estimatedCostUsd: number | null
  pricedSubtotalUsd: number | null
  unpricedRows: number
  inferredPricing: boolean
  inferredPricingRows: number
  rows: number
}

export type BotUsageProviderReport = {
  provider: 'claude' | 'codex'
  scanState: {
    enabled: boolean
    isScanning: boolean
    lastScanCompletedAt: number | null
    lastScanError: string | null
  }
  total: BotUsageCounts | null
  entities: (BotUsageQueryInput['claims'][number] & { usage: BotUsageCounts | null })[]
  outsideRangeEntities: number
  /** Includes other bots and non-bot usage; never part of the selected bot's total. */
  unmatchedHostUsage: BotUsageCounts | null
  unmatchedHostUsageScope: 'host-range-minus-selected-bot'
  legacyRows: number
  excludedSessions: number
}

export type BotUsageReport = {
  schemaVersion: 1
  botId: string
  bot: string
  from: string
  to: string
  hostScope: 'selected-host-native'
  hostInstallationId: string | null
  timezone: string
  dayBasis: 'persisted-host-calendar-day'
  aggregationTimezone: null
  costSource: 'api_equivalent_estimate'
  actualBilledCostUsd: null
  subscriptionQuota: null
  measuredTotal: BotUsageCounts | null
  coverage: {
    complete: false
    temporalOwnershipVerified: false
    unsupportedProviders: string[]
    remoteDispatches: number
    workersWithoutSession: number
    recordsUnavailable: boolean
    unprovenSessionOrigins: number
    nonexclusiveSessionRoots: number
    workerDepthLimit: 8
  }
  providers: BotUsageProviderReport[]
}
