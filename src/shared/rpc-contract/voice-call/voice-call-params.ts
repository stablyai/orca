import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalString, requiredString } from '../rpc-param-primitives'
import {
  VOICE_CALL_MAX_LABEL_LENGTH,
  VOICE_CALL_MAX_MESSAGE_LENGTH
} from '../../voice-call/voice-call-types'

export const VoiceCallTargetParam = lazyZodSchema(() =>
  z.object({
    kind: z.enum(['bot', 'bot-chat', 'session']),
    sessionId: OptionalString,
    worktreeId: OptionalString,
    botId: OptionalString,
    botName: OptionalString,
    label: requiredString('Missing call target label').max(VOICE_CALL_MAX_LABEL_LENGTH)
  })
)

export const VoiceCallStartParams = lazyZodSchema(() =>
  z.object({
    from: OptionalString,
    title: OptionalString,
    message: z.string().max(VOICE_CALL_MAX_MESSAGE_LENGTH).optional(),
    direction: z.enum(['inbound', 'outbound']).optional(),
    target: VoiceCallTargetParam.optional(),
    sessionId: OptionalString,
    worktreeId: OptionalString,
    botName: OptionalString
  })
)

export const VoiceCallAnswerParams = lazyZodSchema(() =>
  z.object({
    callId: requiredString('Missing call ID'),
    action: z.enum(['accept', 'decline']),
    reason: OptionalString
  })
)

export const VoiceCallEndParams = lazyZodSchema(() =>
  z.object({
    callId: requiredString('Missing call ID'),
    reason: OptionalString
  })
)

export const VoiceCallListParams = lazyZodSchema(() =>
  z
    .object({
      callId: OptionalString,
      includeEnded: z.boolean().optional()
    })
    .nullable()
)
