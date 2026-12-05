import {
  AGENT_SESSION_ATTACHMENT_CHUNK_BASE64_CHARS,
  sanitizeAgentSessionAttachmentName
} from '../agent-session/agent-session-attachments'
import { z } from 'zod'
import { FEISHU_APP_ID, FeishuDmAllowlist, FeishuGroupPolicy } from '../bots/feishu-local'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
const feishuBotId = () => z.string().min(1).max(128)
export const FeishuLocalBot = lazyZodSchema(() => z.strictObject({ botId: feishuBotId() }))
export const FeishuLocalConnect = lazyZodSchema(() =>
  z.union([
    FeishuLocalBot.extend({
      profile: z.string().min(1).max(128),
      dmAllowlist: FeishuDmAllowlist.optional()
    }),
    FeishuLocalBot.extend({
      appId: z.string().regex(FEISHU_APP_ID),
      appSecret: z
        .string()
        .min(1)
        .max(256)
        .regex(/^[\x21-\x7e]+$/),
      dmAllowlist: FeishuDmAllowlist.optional(),
      group: FeishuGroupPolicy.optional()
    })
  ])
)
export const FeishuLocalQrBegin = lazyZodSchema(() =>
  z.strictObject({
    botId: feishuBotId(),
    dmAllowlist: FeishuDmAllowlist.optional(),
    group: FeishuGroupPolicy.optional()
  })
)
export const FeishuLocalQrSession = lazyZodSchema(() =>
  z.strictObject({
    botId: feishuBotId(),
    sessionId: z.string().min(1).max(128)
  })
)
export const FeishuLocalRules = lazyZodSchema(() =>
  z.strictObject({
    botId: feishuBotId(),
    dmAllowlist: FeishuDmAllowlist,
    group: FeishuGroupPolicy.nullable()
  })
)

export const FeishuGeneratedFile = lazyZodSchema(() =>
  z.strictObject({
    sessionId: z.string().min(1),
    name: z
      .string()
      .min(1)
      .max(200)
      .refine((v) => sanitizeAgentSessionAttachmentName(v) === v),
    base64: z.string().min(4).max(AGENT_SESSION_ATTACHMENT_CHUNK_BASE64_CHARS).base64()
  })
)
