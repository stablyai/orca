import { z } from 'zod'
import { BotMoveLeft } from '../bots/move/bot-move'
import { chatMoveReason } from '../native-chat/chat-move-reason'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BotMoveStep } from './bot-move-step'
import { ChatMoveCheckParams } from './chat-move/chat-move-check'
import { ChatMoveLockParams } from './chat-move/chat-move-params'
import { ChatMoveStep } from './chat-move/chat-move-start'
import { ChatMoveTransferParams } from './chat-move/chat-move-transfer'

/** One of `from` and `to` is a paired computer, the other, null, is this one. */
export const BotMoveStart = lazyZodSchema(() =>
  z.strictObject({
    botId: z.uuid(),
    from: z.string().min(1).nullable(),
    to: z.string().min(1).nullable(),
    /** The paired computer that the person confirmed. Another one behind the same pairing gets nothing. */
    installationId: z.uuid(),
    sourceLabel: ChatMoveLockParams.shape.label,
    targetLabel: ChatMoveLockParams.shape.label,
    /** The bot is shared with the person here, and its owner offers it to them. It comes here. */
    offer: z
      .strictObject({
        id: z.uuid(),
        orgId: z.string().min(1),
        orgName: z.string().optional(),
        ownerId: z.string().min(1),
        ownerName: z.string()
      })
      .optional()
  })
)
export type BotMoveStart = z.infer<typeof BotMoveStart>
/** Calls a move off, or puts away what one ended with. */
export const BotMoveCancel = lazyZodSchema(() => z.strictObject({ run: z.uuid() }))

/** A step of the move on the computer the bot leaves, asked for by the person it is offered to. */
export const BotMoveOffered = lazyZodSchema(() =>
  z.strictObject({
    botId: z.uuid(),
    offerId: z.uuid(),
    call: z.discriminatedUnion('method', [
      z.strictObject({ method: z.literal('botMove.step'), params: BotMoveStep }),
      z.strictObject({ method: z.literal('chatMove.step'), params: ChatMoveStep }),
      z.strictObject({ method: z.literal('chatMove.check'), params: ChatMoveCheckParams }),
      z.strictObject({ method: z.literal('chatMove.transfer'), params: ChatMoveTransferParams })
    ])
  })
)
export type BotMoveOffered = z.infer<typeof BotMoveOffered>

export const BotMoveProgress = lazyZodSchema(() =>
  z.union([
    /** It waits: 'works' for the bot, 'asks' for the person's answer to it, 'message' until what came in for it
     *  can't come again, 'paused' until the bot may read its mail, 'offline' for the other computer, 'cloud' for
     *  Orca Cloud. 'ending': called off, and only the cloud can say whether that came in time. */
    z.strictObject({
      phase: z.enum([
        'copying',
        'works',
        'asks',
        'message',
        'paused',
        'offline',
        'cloud',
        'moving',
        'ending',
        // Nobody here knows who has it. Both computers and the cloud are asked until one does.
        'unknown'
      ]),
      /** How often it began. More than once when something came in for the bot meanwhile. */
      tries: z.number().int().positive()
    }),
    /** `leftOut`: what the new computer can't have. `left`: changed on the old one after the last copy. */
    z.strictObject({
      result: z.literal('moved'),
      leftOut: z.array(z.string()),
      left: BotMoveLeft.nullish()
    }),
    /** The bot is on the old computer as before, and only the person can remove why. `detail`: what was said no
     *  with, or what is in the way; for 'disk' and 'signed-out', 'source' or 'target'; for 'absent', the file
     *  that is missing in the bot's home, and for 'unreadable' the one that can't be read; for 'not-installed', the agent that the new computer lacks. */
    z.strictObject({
      result: z.literal('stayed'),
      reason: chatMoveReason,
      detail: z.string().optional()
    })
  ])
)
export type BotMoveProgress = z.infer<typeof BotMoveProgress>

/** A move as every window of its desktop shows it, until the bot is there with everything, or a person put away
 *  what it ended with. */
export type BotMoveRun = BotMoveStart & {
  /** Each start is another run. */
  run: string
  progress: BotMoveProgress
}
