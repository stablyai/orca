import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OPENAI_SPEECH_KEY_MAX_LENGTH } from '../../rpc-contract/speech/speech-params'
import { READ_ALOUD_SYNTH_TEXT_MAX_CHARS } from './read-aloud-limits'
import type { SecretAtRestProtection } from '../../secure-storage/secret-at-rest-protection'

export const ReadAloudServerSet = lazyZodSchema(() =>
  z.object({
    baseUrl: z.string().trim().min(1).max(2048),
    model: z.string().trim().min(1).max(200),
    voice: z.string().trim().min(1).max(200),
    apiKey: z.string().trim().max(OPENAI_SPEECH_KEY_MAX_LENGTH).optional()
  })
)

export const ReadAloudSynthesize = lazyZodSchema(() =>
  z.object({
    text: z.string().min(1).max(READ_ALOUD_SYNTH_TEXT_MAX_CHARS)
  })
)

/** What a client may see about the host's speech-output provider. Never carries the key. */
export type ReadAloudServerStatus = {
  configured: boolean
  /** Saved but not readable here: sealed by another Orca app on this computer, or damaged. */
  unreadable: 'sealed-elsewhere' | 'unreadable' | null
  baseUrl: string | null
  model: string | null
  voice: string | null
  hasApiKey: boolean
  protection: SecretAtRestProtection | null
}

/** A blank or missing key keeps the saved one while the base URL reaches the same server. */
export type ReadAloudServerInput = {
  baseUrl: string
  model: string
  voice: string
  apiKey?: string
}

/** `reachable` is false when the server never answered the test phrase; it is saved anyway. */
export type ReadAloudServerSetResult = ReadAloudServerStatus & { reachable: boolean }

export type ReadAloudClip = { mimeType: 'audio/mpeg'; audioBase64: string }
