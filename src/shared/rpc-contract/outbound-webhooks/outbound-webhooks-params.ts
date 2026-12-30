import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OUTBOUND_AGENT_EVENT_TYPES } from '../../outbound-webhooks/outbound-webhook-types'

const eventTypeSchema = () => z.enum(OUTBOUND_AGENT_EVENT_TYPES)

const idString = () => z.string().trim().min(1).max(512)

const secretSchema = () =>
  z
    .string()
    .min(38)
    .max(94)
    .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/, 'Secret must use whsec_<base64> format')

const filtersSchema = () =>
  z
    .object({
      workspaceId: idString().optional(),
      sessionId: idString().optional(),
      dispatchId: idString().optional(),
      agent: z.string().trim().min(1).max(128).optional()
    })
    .strict()

export const OutboundWebhookRegisterParams = lazyZodSchema(() =>
  z
    .object({
      url: z.string().trim().min(1).max(4096),
      events: z.array(eventTypeSchema()).min(1).max(OUTBOUND_AGENT_EVENT_TYPES.length),
      filters: filtersSchema().optional(),
      name: z.string().trim().min(1).max(128).optional(),
      secret: secretSchema().optional(),
      enabled: z.boolean().optional(),
      operationId: z.string().trim().min(1).max(128).optional()
    })
    .strict()
)

export const OutboundWebhookListParams = lazyZodSchema(() =>
  z
    .object({
      includeDisabled: z.boolean().optional()
    })
    .strict()
    .optional()
)

export const OutboundWebhookUpdateParams = lazyZodSchema(() =>
  z
    .object({
      id: idString(),
      name: z.string().trim().min(1).max(128).nullable().optional(),
      events: z.array(eventTypeSchema()).min(1).max(OUTBOUND_AGENT_EVENT_TYPES.length).optional(),
      filters: filtersSchema().optional(),
      enabled: z.boolean().optional(),
      secret: secretSchema().optional(),
      rotateSecret: z.boolean().optional()
    })
    .strict()
    .refine((value) => !(value.secret && value.rotateSecret), {
      message: 'Provide either secret or rotateSecret, not both'
    })
)

export const OutboundWebhookDeleteParams = lazyZodSchema(() =>
  z
    .object({
      id: idString()
    })
    .strict()
)

export const OutboundWebhookTestParams = lazyZodSchema(() =>
  z
    .object({
      id: idString()
    })
    .strict()
)

export type OutboundWebhookRegisterInput = z.infer<typeof OutboundWebhookRegisterParams>
export type OutboundWebhookUpdateInput = z.infer<typeof OutboundWebhookUpdateParams>
