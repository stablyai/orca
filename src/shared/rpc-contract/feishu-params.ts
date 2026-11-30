import * as z from 'zod'
import { FEISHU_PROFILE } from '../automation-feishu-triggers'
import { OptionalString, requiredString } from './rpc-param-primitives'

export const FeishuBotSetParams = z.object({
  botToken: OptionalString,
  callerSessionId: OptionalString,
  botId: requiredString('Missing bot id'),
  on: z.boolean(),
  profile: z.string().regex(FEISHU_PROFILE, 'Expected a lark-cli profile name.').optional()
})
