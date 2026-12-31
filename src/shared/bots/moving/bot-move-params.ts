import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { BotAgentSchema } from '../core/bot-agents'
import { BotSchema } from '../core/bot-record-schemas'

const moveIdSchema = () => z.uuid()
const botIdSchema = () => z.string().min(1).max(200)
/** A paired server's environment id; null is the computer that drives the move. */
const computerSchema = () => z.string().min(1).max(256).nullable()

/** The settings a bot keeps when it moves. What names an account, project or sign-in of the old
 *  computer is left out and listed for the owner. */
export const BotMoveSettingsSchema = lazyZodSchema(() =>
  BotSchema.pick({
    name: true,
    agent: true,
    avatar: true,
    avatarColor: true,
    avatarOutfit: true,
    permissionMode: true,
    launch: true,
    notifications: true,
    members: true,
    slackMirror: true,
    lookAround: true,
    tidyUp: true,
    itemsStale: true,
    codeWork: true,
    questions: true
  })
)
export type BotMoveSettings = z.infer<typeof BotMoveSettingsSchema>

export const BotMoveCheckParams = lazyZodSchema(() =>
  z.object({ botId: botIdSchema(), from: computerSchema(), to: computerSchema() })
)
export const BotMoveStartParams = lazyZodSchema(() =>
  z.object({
    botId: botIdSchema(),
    from: computerSchema(),
    to: computerSchema(),
    schedulesOn: z.boolean()
  })
)
export type BotMoveStartInput = z.infer<typeof BotMoveStartParams>
export const BotMoveListParams = lazyZodSchema(() => z.object({}).optional())
export const BotMoveActParams = lazyZodSchema(() =>
  z.object({ moveId: moveIdSchema(), action: z.enum(['retry', 'cancel', 'dismiss']) })
)

/** Bytes per piece: well under what one pairing call carries. */
export const BOT_MOVE_CHUNK_BYTES = 512 * 1024

/** What the computer driving a move asks of the bot's old computer and its new one. */
export const BotMovePeerParams = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    z.object({
      action: z.literal('from-check'),
      botId: botIdSchema(),
      targetPlatform: z.string().max(32)
    }),
    z.object({
      action: z.literal('from-stop'),
      moveId: moveIdSchema(),
      botId: botIdSchema(),
      peer: z.string().max(256)
    }),
    z.object({
      action: z.literal('from-pack'),
      moveId: moveIdSchema(),
      targetPlatform: z.string().max(32)
    }),
    z.object({
      action: z.literal('from-read'),
      moveId: moveIdSchema(),
      offset: z.number().int().nonnegative()
    }),
    z.object({
      action: z.literal('from-commit'),
      moveId: moveIdSchema(),
      sha256: z.string().max(64)
    }),
    z.object({ action: z.literal('from-finish'), moveId: moveIdSchema() }),
    z.object({ action: z.literal('from-cancel'), moveId: moveIdSchema() }),
    z.object({ action: z.literal('to-check'), agent: BotAgentSchema }),
    z.object({
      action: z.literal('to-create'),
      moveId: moveIdSchema(),
      peer: z.string().max(256),
      settings: BotMoveSettingsSchema,
      /** Its owner had it paused, so it stays paused once it is there. */
      wasPaused: z.boolean()
    }),
    z.object({
      action: z.literal('to-offer'),
      moveId: moveIdSchema(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      key: z.string().min(1).max(256),
      bytes: z.number().int().positive()
    }),
    z.object({
      action: z.literal('to-write'),
      moveId: moveIdSchema(),
      offset: z.number().int().nonnegative(),
      data: z.string().max(BOT_MOVE_CHUNK_BYTES * 2)
    }),
    z.object({ action: z.literal('to-install'), moveId: moveIdSchema() }),
    z.object({
      action: z.literal('to-start'),
      moveId: moveIdSchema(),
      schedulesOn: z.boolean(),
      /** The moves this bot once left the computer by, whose kept copies it replaces. */
      replaces: z.array(moveIdSchema()).max(100).optional()
    }),
    z.object({ action: z.literal('to-abandon'), moveId: moveIdSchema() })
  ])
)
export type BotMovePeerInput = z.infer<typeof BotMovePeerParams>
