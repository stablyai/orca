import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { AI_VAULT_AGENTS } from './ai-vault-types'
import { isCodexProfileName } from '../../agent-launch/startup/codex-profile'

export const AiVaultChatForkSourceSchema = lazyZodSchema(() =>
  z.object({
    agent: z.enum(AI_VAULT_AGENTS),
    sourceAgent: z.enum(AI_VAULT_AGENTS),
    sessionId: z.string().min(1),
    filePath: z.string(),
    cwd: z.string().min(1).nullable(),
    codexHome: z.string().min(1).nullable(),
    // Optional, so an older host's source still parses.
    profile: z.string().refine(isCodexProfileName).optional(),
    profileFingerprint: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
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
