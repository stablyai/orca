import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { OPENAI_SPEECH_KEY_MAX_LENGTH } from '../rpc-contract/speech/speech-params'
import type { SecretAtRestProtection } from '../secure-storage/secret-at-rest-protection'

export const DictationServerSet = lazyZodSchema(() =>
  z.object({
    baseUrl: z.string().trim().min(1).max(2048),
    model: z.string().trim().min(1).max(200),
    // Absent keeps a key saved for the same endpoint.
    apiKey: z.string().trim().max(OPENAI_SPEECH_KEY_MAX_LENGTH).optional()
  })
)

export type DictationServerStatus = {
  configured: boolean
  // Set when a server is saved but this host cannot decrypt it.
  unreadable: 'sealed-elsewhere' | 'unreadable' | null
  baseUrl: string | null
  model: string | null
  hasApiKey: boolean
  protection: SecretAtRestProtection | null
  inUse: boolean
  dictationEnabled: boolean
}

export type DictationServerSetResult = DictationServerStatus & {
  reachable: boolean
  turnedDictationOn: boolean
}
