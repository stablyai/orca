import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  MOBILE_PUSH_APNS_ENVIRONMENTS,
  MOBILE_PUSH_PLATFORMS,
  MOBILE_PUSH_TOKEN_DIGEST_MAX_CHARS
} from '../../notifications/mobile-push-contract'

export const NotificationUnsubscribeParams = lazyZodSchema(() =>
  z.object({
    subscriptionId: z
      .unknown()
      .transform((value) => (typeof value === 'string' && value.length > 0 ? value : ''))
      .pipe(z.string().min(1, 'Missing subscriptionId'))
  })
)

// Catch up after the delivered sequence (#8129); epoch identifies its counter lifetime across desktop restarts
// (#8591). Old clients retain seq-only cuts; replaying a watermark cannot duplicate already-delivered sequences.
export const NotificationGetMissedSinceParams = lazyZodSchema(() =>
  z.object({
    lastSeenSeq: z.number().int().min(0, 'lastSeenSeq must be a non-negative integer'),
    epoch: z.string().optional(),
    includeDesktopSuppressed: z.boolean().optional(),
    deliveredPushes: z
      .array(
        z.object({
          notificationId: z.string().min(1).max(2048),
          notificationEpoch: z.string().min(1).max(128),
          notificationSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
        })
      )
      .max(256)
      .optional()
  })
)

export const NotificationPushFilterParams = lazyZodSchema(() =>
  z.object({
    onlyWhenDesktopAway: z.boolean().optional(),
    onlyWhenAgentNeedsInput: z.boolean().optional(),
    sound: z.boolean().optional(),
    badge: z.boolean().optional(),
    clearBadgeOnOpen: z.boolean().optional()
  })
)

export const NotificationRegisterPushParams = lazyZodSchema(() =>
  z
    .object({
      platform: z.enum(MOBILE_PUSH_PLATFORMS),
      token: z.string().min(1).max(4096),
      apnsEnvironment: z.enum(MOBILE_PUSH_APNS_ENVIRONMENTS).optional(),
      filter: NotificationPushFilterParams
    })
    // Device identity is handler-owned; reject caller-supplied deviceId instead of silently dropping it.
    .strict()
    // APNs tokens require their minting environment; never default a missing one to production.
    .refine((params) => params.platform !== 'ios' || params.apnsEnvironment !== undefined, {
      message: 'apnsEnvironment is required for ios'
    })
)

// Older phones send null params; the digest says which phone on a shared pairing is opting out.
export const NotificationUnregisterPushParams = lazyZodSchema(() =>
  z.object({
    tokenDigest: z.string().min(1).max(MOBILE_PUSH_TOKEN_DIGEST_MAX_CHARS).optional()
  })
)

export const NotificationsSubscribeParams = lazyZodSchema(() =>
  z.object({ includeDesktopSuppressed: z.boolean().optional() }).optional()
)

export const NotificationReportDesktopPresenceParams = lazyZodSchema(() =>
  z.object({ away: z.boolean() })
)

export const NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS = 64
export const NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS = 4096

export const NotificationPushCoverageParams = lazyZodSchema(() =>
  z.object({
    tokenDigests: z
      .array(z.string().min(1).max(MOBILE_PUSH_TOKEN_DIGEST_MAX_CHARS))
      .max(NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS),
    /** The alert's burst-cooldown subject on the host: its attention key, else its workspace id. */
    subject: z.string().min(1).max(NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS),
    /** The producer's identity on the execution host, when the mirror can reproduce it. */
    alertId: z.string().min(1).max(NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS).optional()
  })
)

export type PushCoverageRequest = z.infer<typeof NotificationPushCoverageParams>

export type PushCoverageResult = {
  coveredTokenDigests: string[]
  /** A late mirror still queues its copy. Only the gateway can confirm the provider accepted it. */
  receipts?: { tokenDigest: string; receiptId: string }[]
}
