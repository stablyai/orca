import { chatMoveCheckReason } from '../../native-chat/chat-move-reason'
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ChatMoveCreateParams, ChatMovePackParams } from './chat-move-params'
import { AgentSessionExecutionOptionsSchema } from '../../agent-session/options/protocol/agent-session-execution-options'

const choices = lazyZodSchema(() =>
  z.strictObject({
    agent: ChatMoveCreateParams.shape.agent,
    project: z.string().min(1).nullable(),
    options: AgentSessionExecutionOptionsSchema.optional(),
    permissionMode: z.string().optional()
  })
)

export const ChatMoveCheckParams = lazyZodSchema(() =>
  z.union([
    ChatMovePackParams.extend({
      from: z.uuid().nullable(),
      to: z.uuid().nullable(),
      trial: z.boolean().optional()
    }),
    ChatMovePackParams.extend({ installationId: z.uuid(), trial: z.boolean().optional() }),
    choices.extend({ installationId: z.uuid() })
  ])
)
export type ChatMoveCheckParams = z.infer<typeof ChatMoveCheckParams>

export const ChatMoveCheckReply = lazyZodSchema(() =>
  z.union([
    z.strictObject({
      reason: chatMoveCheckReason
    }),
    choices.extend({
      side: z.literal('source'),
      installationId: z.uuid(),
      working: z.boolean(),
      largeFiles: z.boolean(),
      cleared: z.boolean(),
      name: ChatMoveCreateParams.shape.name
    }),
    z.strictObject({
      side: z.literal('target'),
      installationId: z.uuid(),
      repoId: z.string().nullable(),
      folder: z.string().nullable(),
      options: ChatMoveCreateParams.shape.options,
      automatic: z.boolean(),
      modelChanged: z.boolean()
    })
  ])
)
export type ChatMoveCheckReply = z.infer<typeof ChatMoveCheckReply>
export type ChatMoveCheckResult =
  | ChatMoveCheckReply
  | {
      source: Extract<ChatMoveCheckReply, { side: 'source' }>
      target: Extract<ChatMoveCheckReply, { side: 'target' }>
    }
