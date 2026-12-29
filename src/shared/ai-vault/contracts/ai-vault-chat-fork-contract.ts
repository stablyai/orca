import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { AI_VAULT_AGENTS } from './ai-vault-types'

export const AiVaultChatForkSourceSchema = lazyZodSchema(() =>
  z.object({
    agent: z.enum(AI_VAULT_AGENTS),
    agentCopy: z.string().min(1).optional(),
    sourceAgent: z.enum(AI_VAULT_AGENTS),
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
