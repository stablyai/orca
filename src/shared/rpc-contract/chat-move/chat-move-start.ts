import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ChatMoveCut } from '../../agent-session/lifecycle/resume/agent-session-resume-marker'
import { ChatMoveCheckParams, ChatMoveCheckReply } from './chat-move-check'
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
    ChatMovePackParams.extend({ action: z.literal('inspect'), installationId: z.uuid() }),
    ChatMoveIdentity.extend({
      action: z.literal('stop'),
      confirm: z.boolean(),
      cut: ChatMoveCut.optional()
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
    ChatMoveFinishParams.extend({ action: z.literal('finish'), retry: z.boolean() })
  ])
)
export type ChatMoveStep = z.infer<typeof ChatMoveStep>

const outcome = lazyZodSchema(() =>
  z.enum(['continued', 'released', 'superseded', 'pending', 'unknown', 'refused', 'manual'])
)
const failure = lazyZodSchema(() =>
  ChatMoveCheckReply.options[0].extend({
    reason: ChatMoveCheckReply.options[0].shape.reason.or(
      z.enum(['busy', 'commands', 'agent', 'cancelled', 'absent'])
    )
  })
)
export const ChatMoveStepReply = lazyZodSchema(() =>
  z.union([
    failure,
    z.strictObject({
      state: z.enum(['stopped', 'locked', 'released', 'moved', 'ended']),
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
  plainFiles?: string[]
  modelChanged?: boolean
}
export const chatMoveResultSchema = lazyZodSchema(() =>
  z.strictObject({
    result: z.enum(['failed', 'locked', 'moved', 'released']),
    reason: failure.shape.reason.nullable(),
    direction: z.enum(['from', 'to']),
    working: z.boolean()
  })
)
