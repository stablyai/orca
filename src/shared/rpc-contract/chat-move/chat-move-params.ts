import { ChatMoveCut } from '../../native-chat/chat-move-reason'
import { CreateIntentParams } from '../structured-agent-session/structured-agent-session-core-params'
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isAgentSessionId } from '../../agent-session/identity/agent-session-id'

/** A chat's rows and its files together. */
export const CHAT_MOVE_LIMIT = 200 * 1024 * 1024
export const CHAT_MOVE_CHUNK = 384 * 1024
export const ChatMovePackParams = lazyZodSchema(() =>
  z.strictObject({
    sessionId: z.string().refine(isAgentSessionId),
    /** The bot move this chat goes along with. Without it a bot's chat stays. */
    botMove: z.uuid().optional()
  })
)
export const ChatMoveFile = lazyZodSchema(() =>
  z.strictObject({
    id: z.uuid(),
    byteLength: z.number().int().positive().max(CHAT_MOVE_LIMIT),
    sha256: z.string().regex(/^[a-f0-9]{64}$/)
  })
)
export type ChatMoveFile = z.infer<typeof ChatMoveFile>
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

// The fresh destination session id is also the permanent id of this move.
export const ChatMoveIdentity = lazyZodSchema(() =>
  ChatMovePackParams.extend({
    installationId: z.uuid(),
    targetInstallationId: z.uuid(),
    targetSessionId: z.uuid(),
    /** Which copy of a bot's chat this is. The old computer counts them over the whole move. */
    copy: z.number().int().positive().optional()
  })
)
export type ChatMoveIdentity = z.infer<typeof ChatMoveIdentity>
/** The same chat, computers, move and copy. */
export const isSameChatMove = (a: ChatMoveIdentity, b: ChatMoveIdentity): boolean =>
  a.sessionId === b.sessionId &&
  a.botMove === b.botMove &&
  a.copy === b.copy &&
  a.installationId === b.installationId &&
  a.targetInstallationId === b.targetInstallationId &&
  a.targetSessionId === b.targetSessionId
export const ChatMoveLockParams = lazyZodSchema(() =>
  ChatMoveIdentity.extend({
    label: z.string().trim().min(1).max(512),
    proof: ChatMoveFile.shape.sha256
  })
)
export type ChatMoveLockParams = z.infer<typeof ChatMoveLockParams>
export const ChatMoveCreateParams = lazyZodSchema(() =>
  ChatMoveIdentity.extend({
    file: ChatMoveFile,
    cut: ChatMoveCut.optional(),
    label: ChatMoveLockParams.shape.label,
    worktree: CreateIntentParams.shape.worktree,
    agent: CreateIntentParams.shape.agent,
    options: CreateIntentParams.shape.options,
    name: z.string().max(512).optional()
  })
)
export type ChatMoveCreateParams = z.infer<typeof ChatMoveCreateParams>
export type ChatMoveAnswer = 'arrived' | 'cancelled' | 'absent'
