import { z } from 'zod'
import { BotMoveIdentity, BotMoveLeft } from '../bots/move/bot-move'
import { chatMoveReason } from '../native-chat/chat-move-reason'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BotCreate } from './bots-params'

/** What the new computer makes room for. The rest of the bot's record comes with its files. */
export const ArrivingBot = lazyZodSchema(() =>
  BotCreate.pick({
    name: true,
    agent: true,
    launch: true,
    permissionMode: true,
    avatar: true,
    avatarColor: true,
    avatarOutfit: true
  }).strict()
)

const ChatApps = lazyZodSchema(() => z.array(z.enum(['telegram', 'lark'])))
export type MovingChatApp = z.infer<typeof ChatApps>[number]

/** The tools that the new computer has to be signed in to, by name, those whose sign-in comes along, and the
 *  programs that others start. */
export const BotMoveTools = lazyZodSchema(() =>
  z.strictObject({
    tools: z.array(z.string()),
    saved: z.array(z.string()),
    programs: z.array(z.string()),
    composio: z.boolean(),
    /** One of them couldn't say in time whether it wants a sign-in. */
    unchecked: z.boolean(),
    /** Those that are switched off on this computer. */
    off: ChatApps
  })
)
export type BotMoveTools = z.infer<typeof BotMoveTools>

/** One step of a bot's move, on the computer it concerns. */
export const BotMoveStep = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    /** On each of them, before anything is sent. */
    z.strictObject({ action: z.literal('account'), installationId: z.uuid() }),
    /** Before the question: on the old one what the bot's tools need, and on the new one which of their
     *  programs are there. */
    z.strictObject({ action: z.literal('tools'), installationId: z.uuid(), botId: z.uuid() }),
    z.strictObject({
      action: z.literal('programs'),
      installationId: z.uuid(),
      agent: z.string().min(1).max(64),
      programs: z.array(z.string().min(1).max(1024)).max(256)
    }),
    z.strictObject({ action: z.literal('look'), installationId: z.uuid(), botId: z.uuid() }),
    /** On the old computer. Refuses while the bot works. `label`: what the new one is called. */
    z.strictObject({
      action: z.literal('lock'),
      move: BotMoveIdentity,
      label: z.string().max(256)
    }),
    /** On the old one too. 'compare' says what changed since the last copy; 'hear' only asks how the move
     *  stands. */
    z.strictObject({
      action: z.enum(['compare', 'open', 'hear', 'call-off']),
      move: BotMoveIdentity
    }),
    z.strictObject({ action: z.literal('arrive'), move: BotMoveIdentity, bot: ArrivingBot }),
    /** Once the bot has moved, in this order, all safe to repeat. The new one makes a key for this move; the
     *  old one seals the bot's sign-ins to it; the new one keeps them; the old one forgets what was kept. */
    z.strictObject({ action: z.literal('sign-in-key'), move: BotMoveIdentity }),
    z.strictObject({
      action: z.literal('hand-over'),
      move: BotMoveIdentity,
      key: z.string().max(64)
    }),
    z.strictObject({
      action: z.literal('keep'),
      move: BotMoveIdentity,
      sealed: z.string(),
      part: z.number().int().nonnegative(),
      of: z.number().int().positive().max(32)
    }),
    z.strictObject({
      action: z.literal('forget'),
      move: BotMoveIdentity,
      kept: z.array(z.string()).max(4096)
    }),
    /** On the new one. 'take' asks the cloud for the bot. */
    z.strictObject({ action: z.enum(['take', 'give-up']), move: BotMoveIdentity })
  ])
)
export type BotMoveStep = z.infer<typeof BotMoveStep>

export const BotMoveStepReply = lazyZodSchema(() =>
  z.union([
    z.strictObject({ reason: chatMoveReason }),
    /** What the cloud, or the other computer, said no with. Nothing changed. */
    z.strictObject({ refused: z.string() }),
    z.strictObject({
      bot: ArrivingBot,
      /** The chats that come along. */
      sessionIds: z.array(z.string()),
      works: z.boolean(),
      /** It waits for the answer to a question. */
      asks: z.boolean(),
      paused: z.boolean(),
      /** Only to who gets it as its new owner: what stays in its folder. */
      stays: z.array(z.string()).optional()
    }),
    z.strictObject({ changed: BotMoveLeft }),
    BotMoveTools,
    /** `keeps`: whether it can lock sign-ins away, so that they come along. */
    z.strictObject({ programs: z.array(z.string()), keeps: z.boolean(), off: ChatApps }),
    /** Null: it can't lock them away. */
    z.strictObject({ key: z.string().nullable() }),
    /** `isWhole`: false while some of them can't be read there, so it is asked again later. */
    z.strictObject({ sealed: z.string(), isWhole: z.boolean() }),
    /** Each sign-in that is saved there now. `isWhole`: false while another one could be later. */
    z.strictObject({ kept: z.array(z.string()), isWhole: z.boolean() }),
    /** Null while it is signed out. */
    z.strictObject({ account: z.string().nullable() }),
    z.strictObject({
      state: z.enum(['locked', 'open', 'here', 'gone']),
      left: BotMoveLeft.nullish()
    }),
    z.strictObject({
      answer: z.enum(['arrived', 'cancelled', 'absent']),
      /** The copy of the bot's files that is there from an earlier try. */
      copy: z.number().int().positive().optional()
    })
  ])
)
export type BotMoveStepReply = z.infer<typeof BotMoveStepReply>
