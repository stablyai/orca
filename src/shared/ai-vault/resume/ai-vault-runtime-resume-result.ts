import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { AI_VAULT_AGENTS } from '../contracts/ai-vault-types'
import { AiVaultChatForkSourceSchema } from '../contracts/ai-vault-chat-fork-contract'
import {
  codexSessionResumeOwnershipOnHost,
  isCodexSessionResumeOwnership,
  type CodexSessionResumeOwnership
} from '../../agent-session/lifecycle/codex-session-resume-ownership'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { AiVaultPrepareSessionResumeResult } from './ai-vault-resume-preparation'

const runtimeResumeResultSchema = lazyZodSchema(() =>
  z.object({
    useRealCodexHome: z.boolean(),
    ownership: z.custom<CodexSessionResumeOwnership>(isCodexSessionResumeOwnership).optional(),
    cliForkSource: AiVaultChatForkSourceSchema.optional(),
    substituteCodexHome: z.string().optional(),
    forkedSession: z
      .object({
        sessionId: z.string(),
        agent: z.enum(AI_VAULT_AGENTS),
        filePath: z.string().optional()
      })
      .optional()
  })
)

/** A host-local reply belongs to the runtime this transport addressed, never a payload host id. */
export function readRuntimeAiVaultSessionResumeResult(
  value: unknown,
  executionHostId: ExecutionHostId
): AiVaultPrepareSessionResumeResult {
  const parsed = runtimeResumeResultSchema.safeParse(value)
  if (!parsed.success) {
    throw new Error(
      `Invalid aiVault.prepareSessionResume response: ${parsed.error.issues[0]?.message ?? 'unexpected result shape'}`
    )
  }
  const result = parsed.data
  return result.ownership
    ? { ...result, ownership: codexSessionResumeOwnershipOnHost(result.ownership, executionHostId) }
    : result
}
