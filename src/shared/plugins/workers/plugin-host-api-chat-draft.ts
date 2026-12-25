import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { stripHiddenPromptCharacters } from '../../text/prompt-hidden-characters'
import { encodeWellFormedURIComponent } from '../../text/well-formed-uri-component'
import { PLUGIN_HOST_ID_MAX_LENGTH } from './plugin-host-api-workspace-methods'
import { FRAMES_ONLY, spec } from './plugin-host-method-spec'

export const PLUGIN_CHAT_DRAFT_TEXT_MAX_LENGTH = 16_384
export const PLUGIN_CHAT_DRAFT_QUOTES_MAX = 20
export const PLUGIN_CHAT_DRAFT_LABEL_MAX_LENGTH = 200
export const PLUGIN_CHAT_DRAFT_QUOTE_MAX_LENGTH = 4_096
export const PLUGIN_CHAT_DRAFT_NOTE_MAX_LENGTH = 2_000
export const PLUGIN_CHAT_DRAFT_LOCATOR_MAX_LENGTH = 1_024
export const PLUGIN_CHAT_DRAFT_ATTACHMENTS_MAX = 4
export const PLUGIN_CHAT_DRAFT_ATTACHMENT_NAME_MAX_LENGTH = 120
export const PLUGIN_CHAT_DRAFT_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

export const PLUGIN_CHAT_DRAFT_IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif'
] as const
export type PluginChatDraftImageMimeType = (typeof PLUGIN_CHAT_DRAFT_IMAGE_MIME_TYPES)[number]

/** True when `bytes` starts with the signature of the declared image MIME type. */
export function matchesPluginChatDraftImageSignature(
  mimeType: PluginChatDraftImageMimeType,
  bytes: Uint8Array
): boolean {
  if (bytes.byteLength < 12) {
    return false
  }
  switch (mimeType) {
    case 'image/png':
      return (
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
      )
    case 'image/jpeg':
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    case 'image/gif':
      return (
        bytes[0] === 0x47 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x38 &&
        (bytes[4] === 0x37 || bytes[4] === 0x39) &&
        bytes[5] === 0x61
      )
    case 'image/webp':
      return (
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50
      )
  }
}

export type PluginChatDraftQuote = {
  label: string
  quote?: string
  note?: string
  locator?: string
}

export type PluginChatDraftAttachment = {
  name: string
  mimeType: PluginChatDraftImageMimeType
  bytes: ArrayBuffer | Uint8Array
}

function isLocatorText(value: string): boolean {
  if (value.length === 0 || value.length > PLUGIN_CHAT_DRAFT_LOCATOR_MAX_LENGTH) {
    return false
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) {
      return false
    }
  }
  return true
}

const attachmentBytesSchema = lazyZodSchema(() =>
  z
    .custom<ArrayBuffer | Uint8Array>(
      (value) => value instanceof ArrayBuffer || value instanceof Uint8Array,
      'bytes must be an ArrayBuffer'
    )
    .refine(
      (value) => value.byteLength > 0 && value.byteLength <= PLUGIN_CHAT_DRAFT_MAX_ATTACHMENT_BYTES,
      'attachment bytes must be between 1 byte and 10 MiB'
    )
    .meta({ type: 'ArrayBuffer' })
)

const chatDraftQuoteSchema = lazyZodSchema(() =>
  z.strictObject({
    label: z.string().min(1).max(PLUGIN_CHAT_DRAFT_LABEL_MAX_LENGTH),
    quote: z.string().max(PLUGIN_CHAT_DRAFT_QUOTE_MAX_LENGTH).optional(),
    note: z.string().max(PLUGIN_CHAT_DRAFT_NOTE_MAX_LENGTH).optional(),
    locator: z
      .string()
      .min(1)
      .max(PLUGIN_CHAT_DRAFT_LOCATOR_MAX_LENGTH)
      .refine(isLocatorText, 'locator must not contain control characters')
      .optional()
  })
)

const chatDraftAttachmentSchema = lazyZodSchema(() =>
  z.strictObject({
    name: z.string().min(1).max(PLUGIN_CHAT_DRAFT_ATTACHMENT_NAME_MAX_LENGTH),
    mimeType: z.enum(PLUGIN_CHAT_DRAFT_IMAGE_MIME_TYPES),
    bytes: attachmentBytesSchema
  })
)

export const chatInsertDraftParams = lazyZodSchema(() =>
  z
    .strictObject({
      text: z.string().max(PLUGIN_CHAT_DRAFT_TEXT_MAX_LENGTH).optional(),
      quotes: z.array(chatDraftQuoteSchema).max(PLUGIN_CHAT_DRAFT_QUOTES_MAX).optional(),
      attachments: z
        .array(chatDraftAttachmentSchema)
        .max(PLUGIN_CHAT_DRAFT_ATTACHMENTS_MAX)
        .optional(),
      /** `active`: append to the workspace's visible native chat composer (falling back to the picker). */
      target: z.enum(['active', 'pick']).optional(),
      workspaceId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH).optional()
    })
    .superRefine((params, ctx) => {
      const hasText = Boolean(params.text?.trim())
      const hasQuotes = Boolean(params.quotes && params.quotes.length > 0)
      const hasAttachments = Boolean(params.attachments && params.attachments.length > 0)
      if (!hasText && !hasQuotes && !hasAttachments) {
        ctx.addIssue({
          code: 'custom',
          message: 'provide at least one of text, quotes, or attachments'
        })
      }
      const totalBytes = (params.attachments ?? []).reduce(
        (sum, item) => sum + item.bytes.byteLength,
        0
      )
      if (totalBytes > PLUGIN_CHAT_DRAFT_MAX_ATTACHMENT_BYTES) {
        ctx.addIssue({
          code: 'custom',
          path: ['attachments'],
          message: 'attachments exceed 10 MiB in total'
        })
      }
    })
)

export const chatInsertDraftResult = lazyZodSchema(() =>
  z.object({
    delivered: z.boolean(),
    mode: z.enum(['draft', 'picker']),
    attachmentsAttached: z.number().int().nonnegative()
  })
)

/**
 * Formats sanitized draft text and structured quotes. When called from a custom editor whose host
 * knows `sourceRelativePath`, each quote with a `locator` renders a Markdown file link without
 * exposing that path to the plugin frame.
 */
export function formatPluginChatDraftText(input: {
  text?: string
  quotes?: readonly PluginChatDraftQuote[]
  sourceRelativePath?: string | null
}): string {
  const parts: string[] = []
  const cleanedPath = input.sourceRelativePath ? input.sourceRelativePath.replace(/\\/g, '/') : null
  const quotes = input.quotes ?? []
  for (const [index, entry] of quotes.entries()) {
    const label = stripHiddenPromptCharacters(entry.label)
      .text.replace(/[\r\n]+/g, ' ')
      .trim()
    const cleanLabel = label.replace(/[\\[\]]/g, '\\$&')
    const header =
      cleanedPath && entry.locator
        ? `[${cleanLabel || cleanedPath}](${encodeFileLinkPath(cleanedPath)}#${encodeLinkDestinationPart(entry.locator)})`
        : cleanLabel
    const lines: string[] = []
    if (header) {
      lines.push(quotes.length > 1 ? `[${index + 1}] ${header}` : header)
    }
    if (entry.quote?.trim()) {
      const cleanedQuote = stripHiddenPromptCharacters(entry.quote).text.trim()
      if (cleanedQuote) {
        lines.push(
          cleanedQuote
            .split('\n')
            .map((line) => `> ${line}`)
            .join('\n')
        )
      }
    }
    if (entry.note?.trim()) {
      const cleanedNote = stripHiddenPromptCharacters(entry.note).text.trim()
      if (cleanedNote) {
        lines.push(cleanedNote)
      }
    }
    if (lines.length > 0) {
      parts.push(lines.join('\n'))
    }
  }
  if (input.text?.trim()) {
    const cleanedText = stripHiddenPromptCharacters(input.text).text.trim()
    if (cleanedText) {
      parts.push(cleanedText)
    }
  }
  return parts.join('\n\n')
}

function encodeLinkDestinationPart(value: string): string {
  return encodeWellFormedURIComponent(value).replaceAll('(', '%28').replaceAll(')', '%29')
}

function encodeFileLinkPath(relativePath: string): string {
  return relativePath.split('/').map(encodeLinkDestinationPart).join('/')
}

/** Frame-only draft hand-off API; spread into PLUGIN_HOST_API. */
export const PLUGIN_CHAT_DRAFT_API = {
  'chat.insertDraft': spec({
    summary:
      "Inserts sanitized text, structured quotes, and optional image attachments into the active native Chat composer draft, or opens Orca's native Add to chat picker. Never auto-sends. Custom-editor citation links are formatted host-side so the plugin never learns the file path. Needs a click or key press in the frame; desktop app only.",
    since: 11,
    scope: 'desktop',
    capability: null,
    userActivation: true,
    mutation: true,
    surfaces: FRAMES_ONLY,
    params: chatInsertDraftParams,
    result: chatInsertDraftResult
  })
}
