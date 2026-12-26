import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// Any params stay accepted, as when diagnostics.memory declared none; only `includeAgents: true` asks for agents and chats.
export const DiagnosticsMemoryParams = lazyZodSchema(() =>
  z.preprocess(
    (params) =>
      typeof params === 'object' && params !== null && !Array.isArray(params) ? params : {},
    z.object({ includeAgents: z.unknown().optional() })
  )
)
