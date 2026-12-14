import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SessionId } from './structured-agent-session-identifiers'
import {
  AGENT_SESSION_VOICE_NAME_PATTERN,
  AGENT_SESSION_VOICE_OFFER_MAX_LENGTH
} from '../../agent-session/agent-session-voice-conversation'
import {
  GEMINI_LIVE_MAX_PCM_BASE64_LENGTH,
  GEMINI_LIVE_VOICES
} from '../../agent-session/gemini-live-voice'

export const VoiceConversationParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: SessionId,
      offerSdp: z.string().min(1).max(AGENT_SESSION_VOICE_OFFER_MAX_LENGTH),
      /** Absent: Codex picks its configured or built-in voice. */
      voice: z.string().regex(AGENT_SESSION_VOICE_NAME_PATTERN).optional()
    })
    .strict()
)

export const CodexVoicesParams = lazyZodSchema(() => z.object({ sessionId: SessionId }).strict())

export const GeminiLiveConversationParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: SessionId,
      callId: z.string().min(1).max(128),
      /** Absent: Gemini Live uses its built-in default voice. */
      voice: z.enum(GEMINI_LIVE_VOICES).optional()
    })
    .strict()
)

export const GeminiLiveInputParams = lazyZodSchema(() => {
  const callId = z.string().min(1).max(128)
  return z.discriminatedUnion('kind', [
    z
      .object({
        sessionId: SessionId,
        callId,
        kind: z.literal('audio'),
        pcmBase64: z.string().min(1).max(GEMINI_LIVE_MAX_PCM_BASE64_LENGTH)
      })
      .strict(),
    z
      .object({
        sessionId: SessionId,
        callId,
        kind: z.literal('audio-stream-end')
      })
      .strict(),
    z
      .object({
        sessionId: SessionId,
        callId,
        kind: z.literal('cancel-delegation')
      })
      .strict()
  ])
})
