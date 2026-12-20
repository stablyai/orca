import * as z from 'zod'
import {
  isNativeChatWav,
  MAX_AUDIO_DATA_URL_BYTES
} from '../../native-chat/media/native-chat-audio'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isAgentSessionOptions } from '../../agent-session/lifecycle/agent-session-record'
import { measureUtf8ByteLength } from '../../text/utf8-byte-limits'

export const AgentSessionOptions = lazyZodSchema(() =>
  z.record(z.string(), z.string()).refine(isAgentSessionOptions)
)

export const MAX_PROMPT_BYTES = 256 * 1024
export const MAX_BLOCKS = 64
export const MAX_OPTION_LABEL = 512

export const CompactInstructions = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .refine(
      (text) => !measureUtf8ByteLength(text, { stopAfterBytes: MAX_PROMPT_BYTES }).exceededLimit
    )
)

export const SendImageRefBlock = lazyZodSchema(() =>
  z
    .object({
      type: z.literal('image-ref'),
      path: z.string().min(1).max(4096).optional(),
      url: z.string().min(1).max(4096).optional(),
      alt: z.string().max(MAX_OPTION_LABEL).optional()
    })
    .strict()
    .refine(
      (value) => Boolean(value.path) !== Boolean(value.url),
      'Provide exactly one of path/url'
    )
)

export const SendAudioBlock = lazyZodSchema(() =>
  z
    .object({
      type: z.literal('audio'),
      dataUrl: z.string().refine(isNativeChatWav, 'Invalid WAV audio')
    })
    .strict()
)

/** Clients may author only user turns; provider-owned assistant/tool content must never be forged into another client’s timeline. */
export const SendBlock = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('text'), text: z.string() }).strict(),
    SendImageRefBlock,
    SendAudioBlock
  ])
)

export const MAX_SKILL_REFS = 16

/** A skill the user picked from the menu, by the file its agent selects it by. */
export const SendSkillRef = lazyZodSchema(() =>
  z
    .object({ name: z.string().min(1).max(MAX_OPTION_LABEL), path: z.string().min(1).max(4096) })
    .strict()
)

export const SendBodyStructure = lazyZodSchema(() =>
  z
    .object({
      kind: z.literal('message'),
      role: z.literal('user'),
      blocks: z.array(SendBlock).min(1).max(MAX_BLOCKS),
      skills: z.array(SendSkillRef).min(1).max(MAX_SKILL_REFS).optional()
    })
    .strict()
)

/** Match SendBody’s host UTF-8 byte count where Buffer is unavailable, so clients refuse oversized sends before submission. */
export function structuredAgentSessionBlocksByteLength(blocks: readonly unknown[]): number {
  return measureUtf8ByteLength(JSON.stringify(blocks)).byteLength
}

export function structuredAgentSessionBlocksTooLarge(blocks: readonly unknown[]): boolean {
  let audioBytes = 0
  for (const block of blocks) {
    if (
      block &&
      typeof block === 'object' &&
      'type' in block &&
      block.type === 'audio' &&
      'dataUrl' in block &&
      typeof block.dataUrl === 'string'
    ) {
      audioBytes += block.dataUrl.length
      if (audioBytes > MAX_AUDIO_DATA_URL_BYTES) {
        return true
      }
    }
  }
  // Validated WAV URLs are ASCII. All keys, delimiters, text and images still use the prompt budget.
  return measureUtf8ByteLength(JSON.stringify(blocks), {
    stopAfterBytes: MAX_PROMPT_BYTES + audioBytes
  }).exceededLimit
}

// Buffer-free: phones parse sends too.
export const SendBody = lazyZodSchema(() =>
  SendBodyStructure.refine(
    (value) => !structuredAgentSessionBlocksTooLarge(value.blocks),
    'Message is too large'
  )
)
