import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  ChatMoveFile,
  ChatMovePackParams,
  ChatMoveReadParams,
  ChatMoveStageParams
} from './chat-move-params'
import { BotMoveIdentity } from '../../bots/move/bot-move'
import { ChatMoveCheckReply, ChatMoveCommits } from './chat-move-check'

const size = lazyZodSchema(() => z.number().int().nonnegative())

const bundle = lazyZodSchema(() =>
  z.strictObject({
    file: ChatMoveFile,
    commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
  })
)

export const ChatMoveTransferParams = lazyZodSchema(() =>
  z.strictObject({
    installationId: z.uuid(),
    id: z.uuid(),
    step: z.discriminatedUnion('action', [
      z.strictObject({
        action: z.literal('hold'),
        /** What has to fit here before the first piece comes. */
        space: z
          .strictObject({ files: size, workspace: size, repoId: z.string().nullable() })
          .optional()
      }),
      ChatMovePackParams.extend({
        action: z.literal('pack'),
        project: z.string().nullable(),
        held: ChatMoveCommits
      }),
      ChatMoveReadParams.extend({ action: z.literal('read') }),
      ChatMoveStageParams.extend({ action: z.literal('stage') }),
      bundle.extend({
        action: z.literal('prepare'),
        project: z.string().min(1),
        repoId: z.string()
      }),
      /** The bot's home and records as one file, sent as a chat's is. */
      z.strictObject({
        action: z.literal('pack-bot'),
        botId: z.uuid(),
        /** Its chats that come along. */
        sessionIds: z.array(z.string()),
        moveId: z.string(),
        copy: z.number().int().positive(),
        /** The last copy the new computer has: then only what changed since is sent. */
        since: z.number().int().positive().optional()
      }),
      z.strictObject({
        action: z.literal('unpack-bot'),
        file: ChatMoveFile,
        move: BotMoveIdentity,
        /** Which copy this is. The old computer counts them over the whole move. */
        copy: z.number().int().positive()
      }),
      /** Drops every file the move has here, however many. */
      z.strictObject({ action: z.literal('release') })
    ])
  })
)
export type ChatMoveTransferParams = z.infer<typeof ChatMoveTransferParams>

export const ChatMoveTransferReply = lazyZodSchema(() =>
  z.union([
    /** path: what of the bot's home is in the way. */
    ChatMoveCheckReply.options[0].extend({ path: z.string().optional() }),
    z.strictObject({ ok: z.literal(true) }),
    z.strictObject({
      file: ChatMoveFile,
      proof: ChatMoveFile.shape.sha256,
      bundle: bundle.extend({ workspaceBytes: size }).optional()
    }),
    /** What of the bot's home doesn't come along. */
    z.strictObject({ file: ChatMoveFile.optional(), leftOut: z.array(z.string()) }),
    z.strictObject({ data: ChatMoveStageParams.shape.data }),
    z.strictObject({ size: ChatMoveFile.shape.byteLength }),
    z.strictObject({
      workspaceId: z.string(),
      branch: z.string(),
      plainFiles: z.strictObject({ count: size, names: z.array(z.string()).max(5) })
    })
  ])
)
export type ChatMoveTransferReply = z.infer<typeof ChatMoveTransferReply>
