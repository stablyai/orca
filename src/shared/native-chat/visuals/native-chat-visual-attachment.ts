// Attachment-backed inline visuals for Bot Item comments/descriptions: resolve a directive's filename
// from committed chat-attachment store paths, read via bounded range chunks, enforce strict UTF-8 /
// NUL / 512 KiB limits, and compute fail-closed CSP metadata (hasLocalImages + staticLinks).

import {
  readAttachmentBase64SnapshotInRanges,
  type AttachmentRangeReadOptions
} from '../../agent-session/agent-session-attachment-paged-read'
import type { AttachmentTextRequest } from '../../attachment-text/attachment-text-source'
import { isChatAttachmentStorePath } from '../attachments/native-chat-text-attachment-references'
import {
  NATIVE_CHAT_VISUAL_MAX_BYTES,
  isNativeChatVisualFileName
} from './native-chat-visual-directive'
import {
  extractNativeChatVisualStaticLinks,
  findNativeChatVisualImageRefs
} from './native-chat-visual-images'

export type NativeChatVisualAttachmentDocument = {
  revision: string
  html: string
  path: string
  hasLocalImages: boolean
  hasRetryableImageFailure: false
  staticLinks: ReadonlySet<string>
}

export type NativeChatVisualAttachmentFailure = 'too_large' | 'not_text' | 'unavailable'

export type NativeChatVisualAttachmentReadOutcome =
  | { ok: true; document: NativeChatVisualAttachmentDocument }
  | { ok: false; reason: NativeChatVisualAttachmentFailure }

/** First committed chat-attachment store path in `files` whose basename matches `file`, or null. */
export function resolveNativeChatVisualAttachmentPath(
  files: readonly string[],
  file: string
): string | null {
  if (!isNativeChatVisualFileName(file)) {
    return null
  }
  for (const candidate of files) {
    if (!isChatAttachmentStorePath(candidate)) {
      continue
    }
    const name = candidate.split(/[\\/]/).at(-1) ?? ''
    if (name === file) {
      return candidate
    }
  }
  return null
}

function decodeBase64ToBytes(base64: string): Uint8Array | null {
  if (base64.length === 0) {
    return new Uint8Array(0)
  }
  try {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    return bytes
  } catch {
    return null
  }
}

/** Decode base64 bytes as strict UTF-8 within `maxBytes`, rejecting NUL bytes and invalid UTF-8. */
export function decodeNativeChatVisualAttachmentHtml(
  base64: string,
  maxBytes: number = NATIVE_CHAT_VISUAL_MAX_BYTES
): { ok: true; html: string } | { ok: false; reason: 'too_large' | 'not_text' } {
  const bytes = decodeBase64ToBytes(base64)
  if (!bytes) {
    return { ok: false, reason: 'not_text' }
  }
  if (bytes.byteLength > maxBytes) {
    return { ok: false, reason: 'too_large' }
  }
  if (bytes.includes(0)) {
    return { ok: false, reason: 'not_text' }
  }
  try {
    const html = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return { ok: true, html }
  } catch {
    return { ok: false, reason: 'not_text' }
  }
}

/** Assemble a visual document with fail-closed local-image CSP detection and static link extraction. */
export function buildNativeChatVisualAttachmentDocument(args: {
  path: string
  snapshot: string
  html: string
}): NativeChatVisualAttachmentDocument {
  // Fail closed: attachment-backed visuals never inline local host images, so any local image ref
  // forces the isolated CSP (`allowExternalOrigins === false`) and restricts links to static hrefs.
  const hasLocalImages = findNativeChatVisualImageRefs(args.html).length > 0
  const staticLinks = extractNativeChatVisualStaticLinks(args.html)
  return {
    path: args.path,
    revision: args.snapshot,
    html: args.html,
    hasLocalImages,
    hasRetryableImageFailure: false,
    staticLinks
  }
}

/** Read and validate an attachment-backed visual through `agentSessionAttachment.readTextChunk`. */
export async function readNativeChatVisualAttachment(args: {
  read: (request: AttachmentTextRequest, signal?: AbortSignal) => Promise<unknown>
  path: string
  signal?: AbortSignal
  maxBytes?: number
  options?: AttachmentRangeReadOptions
}): Promise<NativeChatVisualAttachmentReadOutcome> {
  const maxBytes = args.maxBytes ?? NATIVE_CHAT_VISUAL_MAX_BYTES
  if (!isChatAttachmentStorePath(args.path)) {
    return { ok: false, reason: 'unavailable' }
  }
  try {
    const result = await readAttachmentBase64SnapshotInRanges(
      (request) => args.read(request, args.signal),
      args.path,
      maxBytes,
      args.options
    )
    if (args.signal?.aborted) {
      return { ok: false, reason: 'unavailable' }
    }
    if (result === null) {
      return { ok: false, reason: 'too_large' }
    }
    const decoded = decodeNativeChatVisualAttachmentHtml(result.base64, maxBytes)
    if (!decoded.ok) {
      return decoded
    }
    return {
      ok: true,
      document: buildNativeChatVisualAttachmentDocument({
        path: args.path,
        snapshot: result.snapshot,
        html: decoded.html
      })
    }
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
}
