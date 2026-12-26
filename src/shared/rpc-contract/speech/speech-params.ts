import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalString, requiredString } from '../rpc-param-primitives'

export const AUDIO_BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/

export const DICTATION_SAMPLE_RATE = 16_000

/** Cloud transcription takes at most this much audio per dictation. */
export const CLOUD_DICTATION_MAX_SECONDS = 10 * 60

export const PCM_BYTES_PER_SAMPLE = 2

export const MAX_DICTATION_AUDIO_SECONDS = 5

// The host drops a phone dictation it hasn't heard from for this long, so the phone waits no longer for a reconnect.
export const MOBILE_DICTATION_RECONNECT_GRACE_MS = 30_000

// The speech a phone holds through a reconnect, and so what the host holds back behind a missing resend.
export const MOBILE_DICTATION_MAX_PENDING_AUDIO_BYTES =
  (DICTATION_SAMPLE_RATE * PCM_BYTES_PER_SAMPLE * MOBILE_DICTATION_RECONNECT_GRACE_MS) / 1000

export const MAX_DICTATION_AUDIO_CHUNK_BYTES =
  DICTATION_SAMPLE_RATE * PCM_BYTES_PER_SAMPLE * MAX_DICTATION_AUDIO_SECONDS

export const MAX_DICTATION_AUDIO_CHUNK_BASE64_LENGTH =
  Math.ceil(MAX_DICTATION_AUDIO_CHUNK_BYTES / 3) * 4

export function isValidAudioBase64(value: string): boolean {
  return value.length % 4 !== 1 && AUDIO_BASE64_PATTERN.test(value)
}

export const DictationStart = lazyZodSchema(() =>
  z.object({
    dictationId: requiredString('Missing dictation ID'),
    modelId: OptionalString,
    /** Picks the repo's dictionary terms; older hosts strip it. */
    worktreeId: OptionalString
  })
)

export const DictationChunk = lazyZodSchema(() =>
  z.object({
    dictationId: requiredString('Missing dictation ID'),
    audioBase64: requiredString('Missing audio chunk')
      // Bound before Buffer/Float32Array allocation, matching the mobile pending-audio budget.
      .refine(
        (value) => value.length <= MAX_DICTATION_AUDIO_CHUNK_BASE64_LENGTH,
        'Audio chunk is too large'
      )
      // Buffer.from silently discards malformed base64; refuse corrupt PCM instead.
      .refine(isValidAudioBase64, 'Audio chunk must be base64'),
    sampleRate: z.number().finite().positive(),
    // Counts up from 0 per dictation, so a chunk resent after a drop is fed once.
    seq: z.number().int().nonnegative().optional()
  })
)

export const DictationHandle = lazyZodSchema(() =>
  z.object({
    dictationId: requiredString('Missing dictation ID')
  })
)

// Nullable: older phones send null.
export const SpeechSetupRead = lazyZodSchema(() =>
  z
    .object({
      worktreeId: OptionalString,
      // The phone's first language, which Recommended follows; older phones omit it and older hosts strip it.
      locale: OptionalString,
      // Set by phones that can ask for a Deepgram key, so they also get the unready row.
      namesDeepgramKey: z.boolean().optional()
    })
    .nullable()
)

export const SpeechModelDelete = lazyZodSchema(() =>
  z.object({
    modelId: requiredString('Missing model ID'),
    locale: OptionalString,
    namesDeepgramKey: z.boolean().optional()
  })
)

export const SpeechModelAction = lazyZodSchema(() =>
  z.object({
    modelId: requiredString('Missing model ID')
  })
)

export const DictationSetup = lazyZodSchema(() =>
  z.object({
    enabled: z.boolean().optional(),
    modelId: OptionalString,
    dictationMode: z.enum(['toggle', 'hold']).optional(),
    dictationHoldToRecord: z.boolean().optional(),
    // 'auto' or a language tag such as 'es' or 'es-419'.
    dictationLanguage: z
      .string()
      .regex(/^(auto|[a-z]{2,3}(-[A-Za-z0-9]{2,4})?)$/)
      .optional(),
    removeFillerWords: z.boolean().optional(),
    deepgramSmartFormat: z.boolean().optional(),
    deepgramProfanityFilter: z.boolean().optional(),
    locale: OptionalString,
    namesDeepgramKey: z.boolean().optional()
  })
)

/** Why the cap: an OpenAI key is ~200 characters; anything far longer is a paste mistake. */
export const OPENAI_SPEECH_KEY_MAX_LENGTH = 1024

export const OpenAiSpeechKeySet = lazyZodSchema(() =>
  z.object({
    apiKey: z.string().trim().min(1).max(OPENAI_SPEECH_KEY_MAX_LENGTH)
  })
)
