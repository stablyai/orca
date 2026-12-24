import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const ClientEventsSubscribeParams = lazyZodSchema(() =>
  z.object({
    // Only the desktop renderer opts in; main-process relays on the same socket cannot answer host requests.
    browserHostRequests: z.boolean().optional()
  })
)

export const ClientEventsUnsubscribeParams = lazyZodSchema(() =>
  z.object({
    subscriptionId: z
      .unknown()
      .transform((value) => (typeof value === 'string' && value.length > 0 ? value : ''))
      .pipe(z.string().min(1, 'Missing subscriptionId'))
  })
)

export const ClaimLegacyJournalRetirementParams = lazyZodSchema(() =>
  z.strictObject({
    consumer: z.uuid(),
    notAccepting: z.union([z.literal(true), z.int().positive()]).optional(),
    result: z.strictObject({ receipt: z.uuid(), accepted: z.boolean() }).optional()
  })
)

export const MOBILE_OUTCOME_SAMPLE_RATE = 0.03125 as const

export const MOBILE_OUTCOME_FAILURE_REASONS = {
  pair_exchange: [
    'unauthorized',
    'device_not_found',
    'delegated_device',
    'not_a_ticket',
    'ticket_already_exchanged',
    'ticket_exchange_pending',
    'ticket_window_closed',
    'device_token_in_use',
    'exchange_failed'
  ],
  relay_connect: [
    'timeout',
    'unauthorized',
    'registry_unavailable',
    'decrypt',
    'handshake_invalid'
  ],
  send: ['rejected', 'unconfirmed', 'input_clear'],
  switch_send: ['target_lost', 'rejected', 'unconfirmed'],
  mention_discovery: ['identity_mismatch', 'roster_unreadable', 'projection_missing'],
  notification_chat: [
    'workspace_missing',
    'gone',
    'unsupported',
    'unreachable',
    'open_failed',
    'wrong_target'
  ]
} as const

export type MobileOutcomeFeature = keyof typeof MOBILE_OUTCOME_FAILURE_REASONS

export type MobileOutcomeFailureReason<F extends MobileOutcomeFeature = MobileOutcomeFeature> =
  (typeof MOBILE_OUTCOME_FAILURE_REASONS)[F][number]

export type MobileOutcomeObservation = {
  [F in MobileOutcomeFeature]:
    | { feature: F; result: 'success' }
    | { feature: F; result: 'failure'; reason: MobileOutcomeFailureReason<F> }
}[MobileOutcomeFeature]

export type MobileOutcomeCounterKey = {
  [F in MobileOutcomeFeature]: `${F}_success` | `${F}_failure_${MobileOutcomeFailureReason<F>}`
}[MobileOutcomeFeature]

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every entry derives directly from MOBILE_OUTCOME_FAILURE_REASONS.
export const MOBILE_OUTCOME_COUNTER_KEYS = Object.entries(MOBILE_OUTCOME_FAILURE_REASONS).flatMap(
  ([feature, reasons]) => [
    `${feature}_success`,
    ...reasons.map((reason) => `${feature}_failure_${reason}`)
  ]
) as readonly MobileOutcomeCounterKey[]

export const mobileOutcomesDailySchema = lazyZodSchema(() => {
  const c = z.number().int().min(1).max(1_000_000).optional()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every key in MOBILE_OUTCOME_COUNTER_KEYS maps to c.
  const counts = Object.fromEntries(MOBILE_OUTCOME_COUNTER_KEYS.map((key) => [key, c])) as Record<
    MobileOutcomeCounterKey,
    typeof c
  >
  return z
    .object({
      usage_day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      sample_rate: z.literal(MOBILE_OUTCOME_SAMPLE_RATE),
      ...counts
    })
    .strict()
    .refine((row) => MOBILE_OUTCOME_COUNTER_KEYS.some((key) => row[key] !== undefined), {
      message: 'at least one outcome count is required'
    })
})

const clientOutcomeBranches = <
  F extends 'send' | 'switch_send' | 'mention_discovery' | 'notification_chat'
>(
  feature: F
) =>
  [
    z.strictObject({ feature: z.literal(feature), result: z.literal('success') }),
    z.strictObject({
      feature: z.literal(feature),
      result: z.literal('failure'),
      reason: z.enum(MOBILE_OUTCOME_FAILURE_REASONS[feature])
    })
  ] as const

export const ReportMobileOutcomeParams = lazyZodSchema(() =>
  z.union([
    ...clientOutcomeBranches('send'),
    ...clientOutcomeBranches('switch_send'),
    ...clientOutcomeBranches('mention_discovery'),
    ...clientOutcomeBranches('notification_chat')
  ])
)
