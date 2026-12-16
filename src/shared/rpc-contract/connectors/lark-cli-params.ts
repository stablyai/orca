// Shared RPC parameter schemas and result types for native `orca lark` CLI verbs.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { LARK_APP_ID_PATTERN } from '../../connector-bot-lark-contract'

export const LARK_CHAT_ID_PATTERN = /^oc_[A-Za-z0-9_-]{4,128}$/
export const LARK_MESSAGE_ID_PATTERN = /^om_[A-Za-z0-9_-]{4,128}$/
export const LARK_THREAD_ID_PATTERN = /^omt_[A-Za-z0-9_-]{4,128}$/
export const LARK_READ_TARGET_PATTERN = /^o(?:c|mt)_[A-Za-z0-9_-]{4,128}$/
export const LARK_POST_TARGET_PATTERN = /^o(?:c|m|mt)_[A-Za-z0-9_-]{4,128}$/
export const LARK_EMOJI_PATTERN = /^[A-Za-z0-9_+-]{1,64}$/
export const LARK_CLI_MAX_TEXT_BYTES = 256 * 1024

export const LARK_POST_FORMATS = ['card', 'text'] as const
export type LarkPostFormat = (typeof LARK_POST_FORMATS)[number]

export const LARK_CLI_METHOD_NAMES = ['lark.chats', 'lark.read', 'lark.post', 'lark.react'] as const

const createLarkCallerFields = () => ({
  callerSessionId: z.string().min(1).max(256).optional(),
  botToken: z.string().min(1).max(256).optional(),
  botId: z.string().min(1).max(256).optional(),
  appId: z.string().regex(LARK_APP_ID_PATTERN, 'Invalid Feishu / Lark app id').optional()
})

export const LarkChatsParams = lazyZodSchema(() =>
  z.object({
    ...createLarkCallerFields(),
    limit: z.number().int().min(1).max(100).optional()
  })
)

export const LarkReadParams = lazyZodSchema(() =>
  z.object({
    ...createLarkCallerFields(),
    target: z
      .string()
      .regex(LARK_READ_TARGET_PATTERN, 'Target must be a chat id (oc_...) or thread id (omt_...)'),
    limit: z.number().int().min(1).max(50).optional()
  })
)

export const LarkPostParams = lazyZodSchema(() =>
  z.object({
    ...createLarkCallerFields(),
    target: z
      .string()
      .regex(
        LARK_POST_TARGET_PATTERN,
        'Target must be a chat id (oc_...), message id (om_...), or thread id (omt_...)'
      ),
    text: z
      .string()
      .min(1, 'Message text cannot be empty')
      .refine(
        (value) => Buffer.byteLength(value, 'utf8') <= LARK_CLI_MAX_TEXT_BYTES,
        'Message text exceeds the maximum size'
      ),
    inThread: z.boolean().optional(),
    format: z.enum(LARK_POST_FORMATS).optional(),
    postId: z.string().min(1).max(128).optional()
  })
)

export const LarkReactParams = lazyZodSchema(() =>
  z.object({
    ...createLarkCallerFields(),
    messageId: z.string().regex(LARK_MESSAGE_ID_PATTERN, 'Message id must start with om_'),
    emoji: z.string().regex(LARK_EMOJI_PATTERN, 'Invalid Feishu / Lark emoji type')
  })
)

export type LarkCliChat = {
  chatId: string
  name: string
}

export type LarkCliChatsResult = {
  appId: string
  chats: LarkCliChat[]
  hasMore: boolean
}

export type LarkCliMessage = {
  messageId: string
  threadId?: string
  rootId?: string
  parentId?: string
  chatId?: string
  msgType: string
  createTime?: string
  senderId?: string
  senderName?: string
  senderType?: string
  text: string
}

export type LarkCliReadResult = {
  appId: string
  target: string
  containerType: 'chat' | 'thread'
  messages: LarkCliMessage[]
  hasMore: boolean
}

export type LarkCliPostResult = {
  appId: string
  messageId: string
  chatId?: string
  threadId?: string
  rootId?: string
  format: LarkPostFormat
}

export type LarkCliReactResult = {
  appId: string
  messageId: string
  emoji: string
  reactionId: string
}
