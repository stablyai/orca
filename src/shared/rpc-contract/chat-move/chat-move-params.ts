import { ChatMoveCut } from '../../agent-session/lifecycle/resume/agent-session-resume-marker'
import { CreateIntentParams } from '../structured-agent-session/structured-agent-session-core-params'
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

// The fresh destination session id is also the permanent id of this move.
export const ChatMoveIdentity = lazyZodSchema(() =>
  ChatMovePackParams.extend({
    installationId: z.uuid(),
    targetInstallationId: z.uuid(),
    targetSessionId: z.uuid()
  })
)
export type ChatMoveIdentity = z.infer<typeof ChatMoveIdentity>
export const ChatMoveLockParams = lazyZodSchema(() =>
  ChatMoveIdentity.extend({
    label: z.string().trim().min(1).max(512),
    cut: ChatMoveCut.optional(),
    proof: ChatMoveFile.shape.sha256
  })
)
export const ChatMoveFinishParams = lazyZodSchema(() =>
  ChatMoveIdentity.extend({ answer: z.enum(['arrived', 'cancelled']) })
)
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
export type ChatMoveAnswer = 'arrived' | 'cancelled' | 'absent'
