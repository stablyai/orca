import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  AI_VAULT_BOOKMARK_AGENT_MAX_LENGTH,
  AI_VAULT_BOOKMARK_CWD_MAX_LENGTH,
  AI_VAULT_BOOKMARK_NOTE_MAX_LENGTH,
  AI_VAULT_BOOKMARK_SESSION_ID_MAX_LENGTH
} from '../../ai-vault/bookmarks/ai-vault-bookmarks'

const Agent = lazyZodSchema(() => z.string().min(1).max(AI_VAULT_BOOKMARK_AGENT_MAX_LENGTH))
const SessionId = lazyZodSchema(() =>
  z.string().min(1).max(AI_VAULT_BOOKMARK_SESSION_ID_MAX_LENGTH)
)

const note = () => z.string().min(1).max(AI_VAULT_BOOKMARK_NOTE_MAX_LENGTH)

export const AiVaultBookmarkMutationParam = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('add'),
      bookmark: z.strictObject({
        agent: Agent,
        sessionId: SessionId,
        cwd: z.string().min(1).max(AI_VAULT_BOOKMARK_CWD_MAX_LENGTH).nullable(),
        note: note().optional()
      })
    }),
    z.strictObject({ kind: z.literal('remove'), agent: Agent, sessionId: SessionId }),
    z.strictObject({
      kind: z.literal('note'),
      agent: Agent,
      sessionId: SessionId,
      note: note().nullable()
    })
  ])
)
