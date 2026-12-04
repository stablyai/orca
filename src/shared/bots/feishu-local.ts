import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const FEISHU_CLI_MISSING = 'Feishu CLI is not installed on this host'

export const FeishuOpenId = lazyZodSchema(() => z.string().regex(/^ou_[a-zA-Z0-9_-]{1,120}$/))
export const FeishuChatId = lazyZodSchema(() => z.string().regex(/^oc_[a-zA-Z0-9_-]{1,120}$/))
export const FeishuGroupPolicy = lazyZodSchema(() =>
  z.strictObject({
    chatIds: z
      .array(FeishuChatId)
      .min(1)
      .max(20)
      .transform((values) => [...new Set(values)]),
    senders: z
      .array(FeishuOpenId)
      .max(200)
      .transform((values) => [...new Set(values)])
  })
)
export type FeishuGroupPolicy = z.infer<typeof FeishuGroupPolicy>
export const FeishuDmAllowlist = lazyZodSchema(() =>
  z
    .array(FeishuOpenId)
    .max(200)
    .transform((values) => [...new Set(values)])
)
export type FeishuDmAllowlist = z.infer<typeof FeishuDmAllowlist>
export const FeishuRefusal = lazyZodSchema(() =>
  z.strictObject({
    kind: z.enum(['dm', 'group', 'group-sender']),
    id: z.string().min(1).max(128),
    at: z.number().int().nonnegative()
  })
)
export type FeishuRefusal = z.infer<typeof FeishuRefusal>

/** State exposed to the bot owner's setup dialog. CLI credentials stay on the bot's host. */
export type FeishuSetup =
  | { profile: string; dmAllowlist?: FeishuDmAllowlist }
  | {
      appId: string
      appSecret: string
      dmAllowlist?: FeishuDmAllowlist
      group?: FeishuGroupPolicy
    }
export type FeishuRules = {
  dmAllowlist: FeishuDmAllowlist
  group: FeishuGroupPolicy | null
}
export type FeishuLocalState = {
  method?: 'cli' | 'sdk'
  profile?: string
  status:
    | 'off'
    | 'credentials-required'
    | 'disconnect-failed'
    | 'upload-permission'
    | 'connecting'
    | 'pairing'
    | 'verification-failed'
    | 'listening'
    | 'cli-missing'
    | 'permission'
    | 'subscription'
    | 'profile-changed'
    | 'retrying'
    | 'paused'
    | 'review'
    | 'expired'
  appId?: string
  dmAllowlist?: FeishuDmAllowlist
  group?: FeishuGroupPolicy
  lastRefused?: FeishuRefusal | null
  pairingText?: string
}
