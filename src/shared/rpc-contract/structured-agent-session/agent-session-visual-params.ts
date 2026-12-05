import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  isNativeChatCardFileName,
  isNativeChatVisualFileName
} from '../../native-chat/visuals/native-chat-visual-directive'
import {
  NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES,
  isNativeChatVisualImageSrc
} from '../../native-chat/visuals/native-chat-visual-images'
import { SessionId } from './structured-agent-session-identifiers'

// Read visuals on their owning host; accept bare filenames, never another host’s paths.

/** Content revision: hex digest of the file's bytes. */
const Revision = lazyZodSchema(() => z.string().regex(/^[0-9a-f]{16,64}$/))

export const ReadVisualParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: SessionId,
      // A visual's .html, or a native card's .json (hosts with the cards capability).
      file: z
        .string()
        .refine(
          (file) => isNativeChatVisualFileName(file) || isNativeChatCardFileName(file),
          'Invalid visual file name'
        ),
      // The revision the client already holds; a match answers `unchanged` without the bytes.
      knownRevision: Revision.optional()
    })
    .strict()
)

export type AgentSessionReadVisualParams = z.infer<typeof ReadVisualParams>

/** Positive host observations only; transport loss or an older host means unavailable/retryable, never these errors. */
export const AGENT_SESSION_VISUAL_READ_ERRORS = [
  'session_not_found',
  'unsupported_location',
  'not_found',
  'not_a_file',
  'outside_folder',
  'too_large',
  'not_text'
] as const

export type AgentSessionVisualReadError = (typeof AGENT_SESSION_VISUAL_READ_ERRORS)[number]

/** `path`: the visual's absolute path on the owning host. */
export type AgentSessionReadVisualResult =
  | { ok: true; revision: string; sizeBytes: number; path?: string; html: string }
  | { ok: true; revision: string; sizeBytes: number; path?: string; unchanged: true }
  | { ok: false; error: AgentSessionVisualReadError }

export const ReadVisualImageParams = lazyZodSchema(() =>
  z
    .object({
      // The chat whose page names the image, or its scratch folder (`path:<folder>`) for a copy
      // of the page being shared from wherever it was opened.
      sessionId: SessionId.optional(),
      scratchFolder: z.string().startsWith('path:').max(4096).optional(),
      // For a copy being published: only files in the chat's own folder, whoever asks.
      sharedCopy: z.literal(true).optional(),
      // As the page wrote it: an absolute or file: path, or one relative to the chat's folder.
      src: z.string().refine(isNativeChatVisualImageSrc, 'Invalid visual image source'),
      knownRevision: Revision.optional(),
      // Later pages of an image too large for one reply; bytes, a multiple of 3.
      offset: z.number().int().min(0).max(NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES).optional(),
      // What's left of the page's image budget: a larger image is refused before any bytes go.
      maxBytes: z.number().int().min(0).max(NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES).optional()
    })
    .strict()
    .refine((params) => (params.sessionId === undefined) !== (params.scratchFolder === undefined))
)

export type AgentSessionVisualImageReadError =
  | 'session_not_found'
  | 'unsupported_location'
  | 'not_found'
  | 'not_an_image'
  | 'too_large'
  | 'denied'

/** `base64` holds the bytes from `offset`; read on from `offset` + its length until `sizeBytes`. */
export type AgentSessionReadVisualImageResult =
  | {
      ok: true
      revision: string
      mimeType: string
      sizeBytes: number
      offset: number
      base64: string
    }
  | { ok: true; revision: string; unchanged: true }
  | { ok: false; error: AgentSessionVisualImageReadError }
