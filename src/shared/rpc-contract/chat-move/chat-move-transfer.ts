import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  ChatMoveFile,
  ChatMovePackParams,
  ChatMoveReadParams,
  ChatMoveStageParams
} from './chat-move-params'
import { ChatMoveCheckReply } from './chat-move-check'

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
      z.strictObject({ action: z.literal('hold') }),
      ChatMovePackParams.extend({
        action: z.literal('pack'),
        project: z.string().nullable(),
        chatOnly: z.boolean().optional()
      }),
      ChatMoveReadParams.extend({ action: z.literal('read') }),
      ChatMoveStageParams.extend({ action: z.literal('stage') }),
      bundle.extend({
        action: z.literal('prepare'),
        project: z.string().min(1),
        repoId: z.string()
      }),
      z.strictObject({ action: z.literal('release'), files: z.array(ChatMoveFile).max(3) })
    ])
  })
)
export type ChatMoveTransferParams = z.infer<typeof ChatMoveTransferParams>

export const ChatMoveTransferReply = lazyZodSchema(() =>
  z.union([
    ChatMoveCheckReply.options[0],
    z.strictObject({ ok: z.literal(true) }),
    z.strictObject({
      file: ChatMoveFile,
      proof: ChatMoveFile.shape.sha256,
      bundle: bundle.optional()
    }),
    z.strictObject({ data: ChatMoveStageParams.shape.data }),
    z.strictObject({ size: ChatMoveFile.shape.byteLength }),
    z.strictObject({ workspaceId: z.string(), branch: z.string(), plainFiles: z.array(z.string()) })
  ])
)
export type ChatMoveTransferReply = z.infer<typeof ChatMoveTransferReply>
