import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isValidWebhookSecretFormat } from '../../outbound-webhooks/outbound-webhook-secret'
import { OUTBOUND_AGENT_EVENT_TYPES } from '../../outbound-webhooks/outbound-webhook-types'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  isWorktreeHostIdentity
} from '../../worktree/host-qualified-identity'

const eventTypeSchema = () => z.enum(OUTBOUND_AGENT_EVENT_TYPES)

// oxlint-disable-next-line no-control-regex -- reject ASCII/C1 control chars in remote-supplied labels.
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/

const idString = () => z.string().trim().min(1).max(512)

const safeNameSchema = () =>
  z
    .string()
    .trim()
    .min(1)
    .max(128)
    .refine((value) => !CONTROL_CHAR_RE.test(value), {
      message: 'Name must not contain control characters or newlines'
    })

const secretSchema = () =>
  z.string().refine(isValidWebhookSecretFormat, {
    message: 'Secret must use canonical whsec_<base64> format decoding to 24-64 bytes'
  })

function workspaceEmbeddedHost(workspaceId: string): string | undefined {
  if (isWorktreeHostIdentity(workspaceId)) {
    return getExecutionHostIdFromWorktreeHostIdentity(workspaceId)
  }
  const match = /^wt2:([A-Za-z0-9._~%-]+):[A-Za-z0-9._~%-]+$/.exec(workspaceId)
  if (!match) {
    return undefined
  }
  try {
    return decodeURIComponent(match[1])
  } catch {
    return undefined
  }
}

const filtersSchema = () =>
  z
    .object({
      executionHostId: idString().optional(),
      workspaceId: idString().optional(),
      sessionId: idString().optional(),
      dispatchId: idString().optional(),
      agent: z.string().trim().min(1).max(128).optional()
    })
    .strict()
    .refine(
      (value) => {
        if (!value.executionHostId || !value.workspaceId) {
          return true
        }
        const embedded = workspaceEmbeddedHost(value.workspaceId)
        return embedded === undefined || embedded === value.executionHostId
      },
      { message: 'filters.executionHostId conflicts with the host embedded in filters.workspaceId' }
    )

export const OutboundWebhookRegisterParams = lazyZodSchema(() =>
  z
    .object({
      url: z.string().trim().min(1).max(4096),
      events: z.array(eventTypeSchema()).min(1).max(OUTBOUND_AGENT_EVENT_TYPES.length),
      filters: filtersSchema().optional(),
      name: safeNameSchema().optional(),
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
      name: safeNameSchema().nullable().optional(),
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
    .refine(
      (value) =>
        value.name !== undefined ||
        value.events !== undefined ||
        value.filters !== undefined ||
        value.enabled !== undefined ||
        value.secret !== undefined ||
        value.rotateSecret === true,
      {
        message: 'Provide at least one field to update'
      }
    )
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
