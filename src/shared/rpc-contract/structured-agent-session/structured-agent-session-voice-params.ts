import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SessionId } from './structured-agent-session-identifiers'
import {
  AGENT_SESSION_VOICE_NAME_PATTERN,
  AGENT_SESSION_VOICE_OFFER_MAX_LENGTH
} from '../../agent-session/agent-session-voice-conversation'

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
