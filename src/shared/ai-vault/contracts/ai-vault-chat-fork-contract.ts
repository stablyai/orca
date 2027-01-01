import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { AiVaultAgentSchema } from './ai-vault-agent-schema'

export const AiVaultChatForkSourceSchema = lazyZodSchema(() =>
  z.object({
    agent: AiVaultAgentSchema,
    agentCopy: z.string().min(1).optional(),
    sourceAgent: AiVaultAgentSchema,
    sessionId: z.string().min(1),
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
)
