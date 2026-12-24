import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  CONVERSATION_TRANSFER_AGENTS,
  CONVERSATION_TRANSFER_CHUNK_MAX_BYTES,
  CONVERSATION_TRANSFER_FILE_NAME,
  CONVERSATION_TRANSFER_MAX_BYTES,
  CONVERSATION_TRANSFER_MAX_FILES
} from '../../ai-vault/contracts/ai-vault-conversation-transfer'

const offset = lazyZodSchema(() => z.number().int().min(0).max(CONVERSATION_TRANSFER_MAX_BYTES))
const fileIndex = lazyZodSchema(() =>
  z
    .number()
    .int()
    .min(0)
    .max(CONVERSATION_TRANSFER_MAX_FILES - 1)
)

export const AiVaultExportConversationParams = lazyZodSchema(() =>
  z.object({ sessionId: z.string().min(1).max(512) }).strict()
)

export const AiVaultReadConversationExportParams = lazyZodSchema(() =>
  z.object({ exportId: z.string().uuid(), file: fileIndex, offset }).strict()
)

// No path travels: the host derives every destination from the workspace.
export const AiVaultBeginConversationImportParams = lazyZodSchema(() =>
  z
    .object({
      worktree: z.string().min(1).max(4096),
      agent: z.enum(CONVERSATION_TRANSFER_AGENTS),
      providerSessionId: z.string().uuid(),
      files: z
        .array(
          z
            .object({ name: z.string().regex(CONVERSATION_TRANSFER_FILE_NAME), size: offset })
            .strict()
        )
        .min(1)
        .max(CONVERSATION_TRANSFER_MAX_FILES)
    })
    .strict()
)

export const AiVaultAppendConversationImportParams = lazyZodSchema(() =>
  z
    .object({
      uploadId: z.string().uuid(),
      file: fileIndex,
      offset,
      bytesBase64: z.string().max(Math.ceil(CONVERSATION_TRANSFER_CHUNK_MAX_BYTES / 3) * 4 + 8)
    })
    .strict()
)

export const AiVaultConversationImportIdParams = lazyZodSchema(() =>
  z.object({ uploadId: z.string().uuid() }).strict()
)
