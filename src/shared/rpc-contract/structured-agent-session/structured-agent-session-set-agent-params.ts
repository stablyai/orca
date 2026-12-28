import { z } from 'zod'
import { isOrcaSessionId } from '../../agent-session/identity/orca-session-address'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { Identifier } from './structured-agent-session-identifiers'

export const SetAgentParams = lazyZodSchema(() =>
  z.strictObject({
    sessionId: z.string().refine(isOrcaSessionId),
    agent: Identifier('Invalid agent', 128),
    model: Identifier('Invalid model', 256),
    effort: Identifier('Invalid effort', 64).optional(),
    updateBotDefault: z.boolean().optional(),
    operationId: z.uuid()
  })
)

export type SetAgentRequest = z.input<typeof SetAgentParams>
type Selection = { agent: string; model?: string; effort?: string }
export type SetAgentResult = {
  sessionId: string
  previous: Selection
  current: Selection
  status: 'applied' | 'unchanged'
  botDefault: 'unchanged' | 'updated' | 'unconfirmed'
}
