import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { AiVaultAgentSchema } from './ai-vault-agent-schema'

export const AiVaultChatForkSourceSchema = lazyZodSchema(() =>
  z
    .object({
      agent: AiVaultAgentSchema,
      sourceAgent: AiVaultAgentSchema,
      // Older clients reject the empty id instead of trying to resume it.
      fresh: z.literal(true).optional(),
      sessionId: z.string(),
      filePath: z.string(),
      cwd: z.string().min(1).nullable(),
      codexHome: z.string().min(1).nullable(),
      executionHostPlatform: z.enum([
        'aix',
        'android',
        'darwin',
        'freebsd',
        'haiku',
        'linux',
        'openbsd',
        'sunos',
        'win32',
        'cygwin',
        'netbsd'
      ])
    })
    .refine((source) =>
      source.fresh
        ? source.sessionId === '' && source.filePath === '' && source.codexHome === null
        : source.sessionId.length > 0
    )
)
