import * as z from 'zod'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../agent-session/agent-session-attachments'
import { BotNameSchema } from '../core/bot-record-schemas'
import {
  BotGroupRemoteBotsSchema as RemoteBots,
  BotGroupThreadName as ThreadName,
  BotGroupReplyMode
} from './bot-group-schema'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const GroupId = lazyZodSchema(() => z.object({ groupId: z.string().min(1) }))
/** A room in the group: one of its threads, or the original room when absent. */
const Room = lazyZodSchema(() => GroupId.extend({ threadId: z.string().min(1).optional() }))
const Revision = lazyZodSchema(() => GroupId.extend({ revision: z.number().int().positive() }))

export const BotGroupCreate = lazyZodSchema(() =>
  z.object({
    name: BotNameSchema,
    botIds: z.array(z.string().min(1)).min(1).max(32),
    remoteBots: RemoteBots.optional(),
    openTab: z.boolean().optional(),
    // Same shape as `ClientWriteId`; importing it puts the RPC primitives in the journal reader worker.
    clientWriteId: z.string().min(1).max(128).optional()
  })
)

export const BotGroupReplyPosition = lazyZodSchema(() =>
  z.object({ anchor: z.number().int().nonnegative(), id: z.number().int().nonnegative() })
)
const BotGroupReplyRangeSchema = lazyZodSchema(() =>
  z.object({
    first: z.number().int().positive(),
    last: z.number().int().positive(),
    afterId: z.number().int().nonnegative().optional(),
    throughId: z.number().int().nonnegative(),
    after: BotGroupReplyPosition.optional()
  })
)
export type BotGroupReplyRange = z.infer<typeof BotGroupReplyRangeSchema>

export const BotGroupRead = lazyZodSchema(() =>
  Room.extend({
    beforeSequence: z.number().int().positive().optional(),
    includeReplies: z.boolean().optional(),
    replyRange: BotGroupReplyRangeSchema.optional()
  })
)

export const BotGroupTurnRows = lazyZodSchema(() => Room.extend({ operationId: z.string().min(1) }))

export const BotGroupUpdate = lazyZodSchema(() =>
  Revision.extend({
    name: BotNameSchema.optional(),
    botIds: z.array(z.string().min(1)).min(1).max(32).optional(),
    /** The whole remote roster when present; absent keeps it. */
    remoteBots: RemoteBots.optional(),
    replyMode: BotGroupReplyMode.optional()
  })
)

export const BotGroupReorder = lazyZodSchema(() =>
  GroupId.extend({ sidebarOrder: z.number().int().nonnegative() })
)

export const BOT_GROUP_TEXT_LIMIT = 100_000

export const BotGroupSend = lazyZodSchema(() =>
  Revision.extend({
    threadId: Room.shape.threadId,
    messageId: z.string().uuid(),
    followUps: z.enum(['steer', 'queue']).optional(),
    text: z.string().trim().max(BOT_GROUP_TEXT_LIMIT),
    images: z
      .array(z.string().min(1).max(4096))
      .max(AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT, 'Group messages take up to 20 images.')
      .optional()
  }).refine(
    (value) => value.text.length > 0 || (value.images?.length ?? 0) > 0,
    'Message text or image is required.'
  )
)

export const BotGroupSmartSettings = lazyZodSchema(() =>
  Revision.extend({
    topics: z.record(z.string(), z.string().trim().max(160)),
    key: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .regex(/^[\x21-\x7e]+$/)
      .nullish()
  }).strict()
)
export type BotGroupSmartSettings = z.infer<typeof BotGroupSmartSettings>

/** Only a text send from the group's own desktop is eligible for provider selection. */
export const BotGroupSmartSend = lazyZodSchema(() =>
  BotGroupSend.safeExtend({ expectedRecipient: z.string().min(1).optional() }).strict()
)
export type BotGroupSmartSend = z.infer<typeof BotGroupSmartSend>

export const BotGroupStop = lazyZodSchema(() =>
  Room.extend({ botId: z.string().min(1).optional() })
)

export const BotGroupNewThread = lazyZodSchema(() =>
  GroupId.extend({ openTab: z.boolean().optional() })
)

/** A thread named by hand. */
export const BotGroupRenameThread = lazyZodSchema(() =>
  Room.required({ threadId: true }).extend({ title: ThreadName })
)

export const BotGroupDelete = GroupId
