import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isAgentSessionId } from '../../agent-session/identity/agent-session-id'

export const CHAT_MOVE_LIMIT = 50 * 1024 * 1024
export const CHAT_MOVE_CHUNK = 384 * 1024
export const ChatMovePackParams = lazyZodSchema(() =>
  z.strictObject({ sessionId: z.string().refine(isAgentSessionId) })
)
export const ChatMoveFile = lazyZodSchema(() =>
  z.strictObject({
    id: z.uuid(),
    byteLength: z.number().int().positive().max(CHAT_MOVE_LIMIT),
    sha256: z.string().regex(/^[a-f0-9]{64}$/)
  })
)
export type ChatMoveFile = z.infer<typeof ChatMoveFile>
export const ChatMoveDiscardParams = lazyZodSchema(() => z.strictObject({ file: ChatMoveFile }))
export const ChatMoveReadParams = lazyZodSchema(() =>
  z.strictObject({
    file: ChatMoveFile,
    offset: z.number().int().nonnegative().max(CHAT_MOVE_LIMIT)
  })
)
export const ChatMoveStageParams = lazyZodSchema(() =>
  ChatMoveReadParams.extend({
    data: z
      .base64()
      .min(1)
      .max((CHAT_MOVE_CHUNK * 4) / 3)
  })
)
