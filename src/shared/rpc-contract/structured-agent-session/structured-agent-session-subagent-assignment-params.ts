import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionsParams } from './structured-agent-session-core-params'

export const SubagentAssignmentParams = lazyZodSchema(() =>
  OptionsParams.extend({
    agentId: z.string().uuid(),
    rosterItemId: z.string().min(1).max(4096)
  }).strict()
)
