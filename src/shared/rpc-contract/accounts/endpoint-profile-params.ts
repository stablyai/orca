import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  ENDPOINT_PROFILE_AGENTS,
  ENDPOINT_PROFILE_API_KEY_MAX_LENGTH,
  ENDPOINT_PROFILE_PROTOCOLS
} from '../../endpoint-profiles/endpoint-profile-types'

const label = () => z.string().trim().min(1).max(80)
const agents = () => z.array(z.enum(ENDPOINT_PROFILE_AGENTS)).max(ENDPOINT_PROFILE_AGENTS.length)

export const EndpointProfileAddParams = lazyZodSchema(() =>
  z.strictObject({
    label: label(),
    protocol: z.enum(ENDPOINT_PROFILE_PROTOCOLS),
    baseUrl: z.string().trim().min(1).max(2_048),
    apiKey: z.string().trim().min(1).max(ENDPOINT_PROFILE_API_KEY_MAX_LENGTH),
    presetId: z.string().trim().min(1).max(64).optional(),
    agents: agents()
  })
)

export const EndpointProfileUpdateParams = lazyZodSchema(() =>
  z.strictObject({
    id: z.string().min(1).max(64),
    label: label().optional(),
    agents: agents().optional(),
    defaultModel: z.string().trim().min(1).max(200).nullable().optional(),
    allowAutomations: z.boolean().optional()
  })
)

export const EndpointProfileSelectParams = lazyZodSchema(() =>
  z.strictObject({
    agent: z.enum(ENDPOINT_PROFILE_AGENTS),
    id: z.string().min(1).max(64).nullable()
  })
)

export const EndpointProfileIdParams = lazyZodSchema(() =>
  z.strictObject({ id: z.string().min(1).max(64) })
)
