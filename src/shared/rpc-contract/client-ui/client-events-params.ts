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

export const MOBILE_OUTCOME_COUNTER_KEYS = [
  'pair_exchange_success',
  'pair_exchange_failure_unauthorized',
  'pair_exchange_failure_device_not_found',
  'pair_exchange_failure_delegated_device',
  'pair_exchange_failure_not_a_ticket',
  'pair_exchange_failure_ticket_already_exchanged',
  'pair_exchange_failure_ticket_exchange_pending',
  'pair_exchange_failure_ticket_window_closed',
  'pair_exchange_failure_device_token_in_use',
  'pair_exchange_failure_exchange_failed',
  'relay_connect_success',
  'relay_connect_failure_timeout',
  'relay_connect_failure_unauthorized',
  'relay_connect_failure_registry_unavailable',
  'relay_connect_failure_decrypt',
  'relay_connect_failure_handshake_invalid',
  'send_success',
  'send_failure_rejected',
  'send_failure_unconfirmed',
  'send_failure_input_clear',
  'switch_send_success',
  'switch_send_failure_target_lost',
  'switch_send_failure_rejected',
  'switch_send_failure_unconfirmed',
  'mention_discovery_success',
  'mention_discovery_failure_identity_mismatch',
  'mention_discovery_failure_roster_unreadable',
  'mention_discovery_failure_projection_missing',
  'notification_chat_success',
  'notification_chat_failure_workspace_missing',
  'notification_chat_failure_gone',
  'notification_chat_failure_unsupported',
  'notification_chat_failure_unreachable',
  'notification_chat_failure_open_failed',
  'notification_chat_failure_wrong_target'
] as const

export type MobileOutcomeCounterKey = (typeof MOBILE_OUTCOME_COUNTER_KEYS)[number]

export const mobileOutcomesDailySchema = lazyZodSchema(() => {
  const c = z.number().int().min(1).max(1_000_000).optional()
  return z
    .object({
      usage_day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      sample_rate: z.literal(MOBILE_OUTCOME_SAMPLE_RATE),
      pair_exchange_success: c,
      pair_exchange_failure_unauthorized: c,
      pair_exchange_failure_device_not_found: c,
      pair_exchange_failure_delegated_device: c,
      pair_exchange_failure_not_a_ticket: c,
      pair_exchange_failure_ticket_already_exchanged: c,
      pair_exchange_failure_ticket_exchange_pending: c,
      pair_exchange_failure_ticket_window_closed: c,
      pair_exchange_failure_device_token_in_use: c,
      pair_exchange_failure_exchange_failed: c,
      relay_connect_success: c,
      relay_connect_failure_timeout: c,
      relay_connect_failure_unauthorized: c,
      relay_connect_failure_registry_unavailable: c,
      relay_connect_failure_decrypt: c,
      relay_connect_failure_handshake_invalid: c,
      send_success: c,
      send_failure_rejected: c,
      send_failure_unconfirmed: c,
      send_failure_input_clear: c,
      switch_send_success: c,
      switch_send_failure_target_lost: c,
      switch_send_failure_rejected: c,
      switch_send_failure_unconfirmed: c,
      mention_discovery_success: c,
      mention_discovery_failure_identity_mismatch: c,
      mention_discovery_failure_roster_unreadable: c,
      mention_discovery_failure_projection_missing: c,
      notification_chat_success: c,
      notification_chat_failure_workspace_missing: c,
      notification_chat_failure_gone: c,
      notification_chat_failure_unsupported: c,
      notification_chat_failure_unreachable: c,
      notification_chat_failure_open_failed: c,
      notification_chat_failure_wrong_target: c
    })
    .strict()
    .refine((row) => MOBILE_OUTCOME_COUNTER_KEYS.some((key) => row[key] !== undefined), {
      message: 'at least one outcome count is required'
    })
})

export const ReportMobileOutcomeParams = lazyZodSchema(() =>
  z.union([
    z.strictObject({ feature: z.literal('send'), result: z.literal('success') }),
    z.strictObject({
      feature: z.literal('send'),
      result: z.literal('failure'),
      reason: z.enum(MOBILE_OUTCOME_FAILURE_REASONS.send)
    }),
    z.strictObject({ feature: z.literal('switch_send'), result: z.literal('success') }),
    z.strictObject({
      feature: z.literal('switch_send'),
      result: z.literal('failure'),
      reason: z.enum(MOBILE_OUTCOME_FAILURE_REASONS.switch_send)
    }),
    z.strictObject({ feature: z.literal('mention_discovery'), result: z.literal('success') }),
    z.strictObject({
      feature: z.literal('mention_discovery'),
      result: z.literal('failure'),
      reason: z.enum(MOBILE_OUTCOME_FAILURE_REASONS.mention_discovery)
    }),
    z.strictObject({ feature: z.literal('notification_chat'), result: z.literal('success') }),
    z.strictObject({
      feature: z.literal('notification_chat'),
      result: z.literal('failure'),
      reason: z.enum(MOBILE_OUTCOME_FAILURE_REASONS.notification_chat)
    })
  ])
)
