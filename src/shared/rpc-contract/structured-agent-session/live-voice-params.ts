import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SessionId } from './structured-agent-session-identifiers'

export const LiveVoiceParams = lazyZodSchema(() => {
  const call = z.object({ sessionId: SessionId, callId: z.string().uuid() }).strict()
  return z.discriminatedUnion('action', [
    call.extend({
      action: z.literal('start'),
      sdp: z
        .string()
        .max(65536)
        .startsWith('v=0')
        .refine(
          (sdp) =>
            /^m=audio /m.test(sdp) &&
            /^m=application /m.test(sdp) &&
            !/^m=(?!audio |application )/m.test(sdp)
        )
    }),
    call.extend({ action: z.literal('poll') }),
    call.extend({ action: z.literal('cancelTask'), id: z.string().uuid() }),
    call.extend({
      action: z.literal('shareFrame'),
      token: z.string().uuid(),
      image: z.string().min(80).max(512000).startsWith('/9j/'),
      consent: z.literal(true)
    }),
    call.extend({ action: z.literal('cancelFrame'), token: z.string().uuid() }),
    call.extend({
      action: z.literal('stop'),
      /** Why the caller ended it, for the host's log. */
      reason: z
        .string()
        .regex(/^[\w-]{1,60}$/)
        .optional()
    })
  ])
})
