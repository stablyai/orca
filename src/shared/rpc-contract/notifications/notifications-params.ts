import { z } from 'zod'
import { parseLegacyNumericPaneKey, parsePaneKey } from '../../workspace-layout/stable-pane-id'
import { chatPaneKeySessionId } from '../../agent-session/view/chat-pane-address'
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
    sound: z.boolean().optional()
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

export const NotificationsSubscribeParams = lazyZodSchema(() =>
  z.object({ includeDesktopSuppressed: z.boolean().optional() }).optional()
)

export const NotificationReportDesktopPresenceParams = lazyZodSchema(() =>
  z.object({ away: z.boolean() })
)

export const NotificationSetThreadSnoozeParams = lazyZodSchema(() =>
  z
    .object({
      paneKey: z
        .string()
        .min(1)
        .max(4096)
        .refine(
          (key) =>
            !!(parsePaneKey(key) || chatPaneKeySessionId(key) || parseLegacyNumericPaneKey(key))
        ),
      revision: z.number().int().positive(),
      clearForMs: z.number().int().nonnegative().max(8_640_000_000_000_000).optional(),
      snooze: z
        .object({
          remainingMs: z.number().int().positive().max(8_640_000_000_000_000),
          agent: z.string().min(1).max(256),
          provider: z.string().max(4096).optional(),
          requests: z.array(z.string().min(1).max(4096)).max(1024).readonly().optional(),
          workerPrompts: z
            .array(
              z
                .object({
                  pane: z.string().min(1).max(4096),
                  dispatch: z.string().min(1).max(4096),
                  prompts: z.array(z.string().min(1).max(4096)).max(1024).readonly()
                })
                .strict()
            )
            .max(1024)
            .readonly()
            .optional(),
          faultAt: z.number().finite().nonnegative().optional(),
          promptAt: z.number().finite().nonnegative().optional(),
          promptId: z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .optional(),
          promptInteractionId: z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .optional(),
          sentAt: z.number().finite().nonnegative()
        })
        .strict()
        .nullable()
    })
    .strict()
)

export type SetThreadSnoozeRequest = z.infer<typeof NotificationSetThreadSnoozeParams>

/** A refusal names the choice that won and its age; older hosts name neither. */
export type SetThreadSnoozeResult = { applied: boolean; revision?: number; ageMs?: number }

export type NotificationRpcResults = {
  'notifications.setThreadSnooze': SetThreadSnoozeResult
}

export const NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS = 64
export const NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS = 4096

export const NotificationPushCoverageParams = lazyZodSchema(() =>
  z.object({
    tokenDigests: z
      .array(z.string().min(1).max(MOBILE_PUSH_TOKEN_DIGEST_MAX_CHARS))
      .max(NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS),
    /** The alert's burst-cooldown subject on the host: its attention key, else its workspace id. */
    subject: z.string().min(1).max(NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS),
    /** A terminal question can get through during another pane's burst. */
    pane: z
      .object({
        key: z.string().min(1).max(NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS),
        needsInput: z.boolean()
      })
      .optional(),
    /** The producer's identity on the execution host, when the mirror can reproduce it. */
    alertId: z.string().min(1).max(NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS).optional()
  })
)

export type PushCoverageRequest = z.infer<typeof NotificationPushCoverageParams>

export type PushCoverageResult = {
  coveredTokenDigests: string[]
  /** A late mirror still queues its copy. Only the gateway can confirm the provider accepted it. */
  receipts?: { tokenDigest: string; receiptId: string }[]
  /** False while any desktop is active on this host, so an idle mirror holds away-only phones too. */
  desktopAway?: boolean
}
