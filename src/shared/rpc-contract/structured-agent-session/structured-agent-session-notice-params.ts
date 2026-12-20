import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  SILENT_CHAT_NOTICE_ID_MAX_CHARS,
  SILENT_CHAT_NOTICE_LABEL_MAX_CHARS,
  SILENT_CHAT_NOTICE_MAX_CHARS
} from '../../native-chat/transcript/notices/silent-chat-notice'
import { requiredString } from '../rpc-param-primitives'

export const NoticeParams = lazyZodSchema(() =>
  z.object({
    sessionId: requiredString('Missing session id'),
    text: z.string().trim().min(1, 'Missing notice text').max(SILENT_CHAT_NOTICE_MAX_CHARS),
    id: z.string().trim().min(1).max(SILENT_CHAT_NOTICE_ID_MAX_CHARS).optional(),
    label: z.string().trim().min(1).max(SILENT_CHAT_NOTICE_LABEL_MAX_CHARS).optional()
  })
)

export const TurnOriginParams = lazyZodSchema(() =>
  z.object({
    sessionId: requiredString('Missing session id')
  })
)
