import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  isCustomAcpAgentId,
  type CustomAcpAgentId
} from '../../agent-launch/custom-acp/custom-acp-agent'

export const AcpRegistryAgentParams = lazyZodSchema(() =>
  z.strictObject({ id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/) })
)

export const CustomAcpAgentCheckParams = lazyZodSchema(() =>
  z.strictObject({ agent: z.custom<CustomAcpAgentId>(isCustomAcpAgentId) })
)

export const CustomAcpAgentSignInParams = lazyZodSchema(() =>
  z.strictObject({
    agent: z.custom<CustomAcpAgentId>(isCustomAcpAgentId),
    methodId: z.string().min(1).max(256),
    /** The check the sign-in was picked from; the host refuses it if the agent changed since. */
    checkedAt: z.number().int().nonnegative()
  })
)
