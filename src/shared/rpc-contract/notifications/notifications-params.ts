import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  MOBILE_PUSH_APNS_ENVIRONMENTS,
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
      // Only a phone calls this method; 'web' registers through notifications.registerWebPush instead.
      platform: z.enum(['ios', 'android']),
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

// Field names/shape mirror cloud/packages/push-contract's WebPushSubscriptionSchema; the handler
// JSON-serializes this into the generic `token` string the gateway's platform:'web' row expects.
export const NotificationRegisterWebPushParams = lazyZodSchema(() =>
  z
    .object({
      endpoint: z.string().url().min(1).max(2048),
      keys: z
        .object({
          p256dh: z.string().min(1).max(256),
          auth: z.string().min(1).max(256)
        })
        .strict(),
      filter: NotificationPushFilterParams
    })
    // Device identity is handler-owned; reject caller-supplied deviceId instead of silently dropping it.
    .strict()
)

export const NotificationsSubscribeParams = lazyZodSchema(() =>
  z.object({ includeDesktopSuppressed: z.boolean().optional() }).optional()
)

export const NotificationReportDesktopPresenceParams = lazyZodSchema(() =>
  z.object({ away: z.boolean() })
)

export const NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS = 64

export const NotificationPushCoverageParams = lazyZodSchema(() =>
  z.object({
    tokenDigests: z
      .array(z.string().min(1).max(MOBILE_PUSH_TOKEN_DIGEST_MAX_CHARS))
      .max(NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS),
    /** The alert's burst-cooldown subject on the host: its attention key, else its workspace id. */
    subject: z.string().min(1).max(4096)
  })
)

export type NotificationPushCoverageRequest = z.infer<typeof NotificationPushCoverageParams>
