import { z } from 'zod'
import { SessionId } from './structured-agent-session-identifiers'
import {
  AGENT_SESSION_VOICE_NAME_PATTERN,
  AGENT_SESSION_VOICE_OFFER_MAX_LENGTH
} from '../../agent-session/agent-session-voice-conversation'
import {
  GEMINI_LIVE_MAX_PCM_BASE64_LENGTH,
  GEMINI_LIVE_VOICES
} from '../../agent-session/gemini-live-voice'

const VoiceCallId = z.string().min(1).max(128)

export const VoiceConversationParams = z
  .object({
    sessionId: SessionId,
    offerSdp: z.string().min(1).max(AGENT_SESSION_VOICE_OFFER_MAX_LENGTH),
    /** Absent: Codex picks its configured or built-in voice. */
    voice: z.string().regex(AGENT_SESSION_VOICE_NAME_PATTERN).optional()
  })
  .strict()

export const CodexVoicesParams = z.object({ sessionId: SessionId }).strict()

export const GeminiLiveConversationParams = z
  .object({
    sessionId: SessionId,
    callId: VoiceCallId,
    /** Absent: Gemini Live uses its built-in default voice. */
    voice: z.enum(GEMINI_LIVE_VOICES).optional()
  })
  .strict()

export const GeminiLiveInputParams = z.discriminatedUnion('kind', [
  z
    .object({
      sessionId: SessionId,
      callId: VoiceCallId,
      kind: z.literal('audio'),
      pcmBase64: z.string().min(1).max(GEMINI_LIVE_MAX_PCM_BASE64_LENGTH)
    })
    .strict(),
  z
    .object({
      sessionId: SessionId,
      callId: VoiceCallId,
      kind: z.literal('audio-stream-end')
    })
    .strict(),
  z
    .object({
      sessionId: SessionId,
      callId: VoiceCallId,
      kind: z.literal('cancel-delegation')
    })
    .strict()
])
