import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isAiVaultAgent } from './ai-vault-types'

export const AiVaultAgentSchema = lazyZodSchema(() =>
  z.string().refine(isAiVaultAgent, 'Invalid AI Vault agent')
)
