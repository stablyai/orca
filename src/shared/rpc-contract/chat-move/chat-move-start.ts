import { chatMoveReason } from '../../native-chat/chat-move-reason'
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ChatMoveCut } from '../../agent-session/lifecycle/resume/agent-session-resume-marker'
import { ChatMoveCheckParams } from './chat-move-check'
import {
  ChatMoveCreateParams,
  ChatMoveFinishParams,
  ChatMoveIdentity,
  ChatMoveLockParams,
  ChatMovePackParams
} from './chat-move-params'

export const ChatMoveStartParams = lazyZodSchema(() =>
  ChatMoveCheckParams.options[0].omit({ trial: true }).extend({
    action: z.enum(['start', 'resolve', 'retry', 'keep']),
    sourceLabel: ChatMoveLockParams.shape.label,
    targetLabel: ChatMoveLockParams.shape.label,
    confirmCommands: z.boolean().optional()
  })
)
export type ChatMoveStartParams = z.infer<typeof ChatMoveStartParams>

export const ChatMoveStep = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    ChatMovePackParams.extend({ action: z.literal('copy'), targetSessionId: z.uuid() }),
    ChatMovePackParams.extend({ action: z.literal('inspect'), installationId: z.uuid() }),
    ChatMoveIdentity.extend({
      action: z.literal('stop'),
      confirm: z.boolean()
    }),
    ChatMoveIdentity.extend({ action: z.literal('end') }),
    ChatMoveLockParams.extend({
      action: z.literal('lock'),
      commit: z
        .string()
        .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
        .optional()
    }),
    ChatMoveCreateParams.extend({ action: z.literal('create') }),
    ChatMoveIdentity.extend({ action: z.enum(['decision', 'cancel']) }),
    ChatMoveFinishParams.extend({ action: z.literal('finish'), retry: z.uuid().optional() })
  ])
)
export type ChatMoveStep = z.infer<typeof ChatMoveStep>

const outcome = lazyZodSchema(() =>
  z.enum(['continued', 'released', 'superseded', 'pending', 'unknown', 'refused', 'manual'])
)
const failure = lazyZodSchema(() => z.strictObject({ reason: chatMoveReason }))
export const ChatMoveStepReply = lazyZodSchema(() =>
  z.union([
    failure,
    z.strictObject({ copyId: z.string() }),
    z.strictObject({
      state: z.enum(['stopped', 'stale', 'locked', 'released', 'moved', 'ended']),
      retryFailure: chatMoveReason.optional(),
      cut: ChatMoveCut.optional(),
      outcome: outcome.optional()
    }),
    z.strictObject({
      identity: ChatMoveIdentity,
      answer: z.enum(['arrived', 'cancelled', 'absent']),
      outcome: outcome.optional()
    }),
    z.strictObject({ identity: ChatMoveIdentity, state: z.literal('found') })
  ])
)
export type ChatMoveStepReply = z.infer<typeof ChatMoveStepReply>
export type ChatMoveResult = {
  state: 'failed' | 'locked' | 'moved' | 'released'
  reason?: z.infer<typeof failure>['reason']
  outcome?: z.infer<typeof outcome>
  identity?: ChatMoveIdentity
  branch?: string
  plainFiles?: { count: number; names: string[] }
  modelChanged?: boolean
}
