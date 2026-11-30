import { normalizeNativeChatUserText } from '../images/native-chat-image-transcript-markers'
import {
  nativeChatTextWithoutUploadedFiles,
  nativeChatUploadedFilePaths
} from '../../attachments/native-chat-text-attachment-references'
import { isImageRefBlock, type NativeChatMessage } from '../../native-chat-types'

export type NativeChatPendingOccurrence = {
  text: string
  imagePaths?: readonly string[]
  sentAt: number
  afterMessageId?: string | null
  afterMessageTimestamp?: number | null
  matchingOccurrence?: number
  matchingAfterTimestamp?: number
}

export function nativeChatPendingBoundaries(
  pending: readonly NativeChatPendingOccurrence[],
  messages: readonly NativeChatMessage[]
): ReadonlyMap<string, number | null> {
  const positions = new Map<string, number | null>()
  for (const { afterMessageId } of pending) {
    if (typeof afterMessageId === 'string') {
      positions.set(afterMessageId, null)
    }
  }
  // Use the last occurrence of each boundary, usually at the transcript tail.
  let remaining = positions.size
  for (let i = messages.length - 1; i >= 0 && remaining > 0; i--) {
    const id = messages[i]!.id
    if (positions.get(id) === null) {
      positions.set(id, i)
      remaining--
    }
  }
  return positions
}

export function normalizeNativeChatPendingText(text: string): string {
  return normalizeNativeChatUserText(text)
}

export function nativeChatPendingContentKey(
  pending: Pick<NativeChatPendingOccurrence, 'text' | 'imagePaths'>
): string {
  const text = normalizeNativeChatPendingText(pending.text)
  if (text) {
    return `text:${text}`
  }
  const imagePaths = pending.imagePaths?.filter(Boolean) ?? []
  return imagePaths.length > 0 ? `images:${JSON.stringify(imagePaths)}` : 'empty'
}

// Some CLIs retain pasted attachment paths as prompt text, space-separated or glued. A terminal chat
// types a stored path with its spaces backslash-escaped, or a Windows one in double quotes.
export function pastedImagePathPrefixes(imagePaths: readonly string[] | undefined): string[] {
  const paths = imagePaths?.map(normalizeNativeChatPendingText).filter(Boolean) ?? []
  if (paths.length === 0) {
    return []
  }
  const escaped = paths.map((path) => path.replace(/ /g, '\\ '))
  const quoted = paths.map((path) => (/\s/.test(path) ? `"${path}"` : path))
  return [
    ...new Set([
      paths.join(' '),
      paths.join(''),
      escaped.join(' '),
      escaped.join(''),
      quoted.join(' '),
      quoted.join('')
    ])
  ]
}

export function nativeChatUserMessageContentKeyFromText(
  message: NativeChatMessage,
  normalizedText: string | null,
  sentImagePaths?: readonly string[],
  prefixes?: readonly string[]
): string | null {
  if (message.role !== 'user') {
    return null
  }
  let text = normalizedText ?? ''
  // Uploaded files draw as chips, so a send's echo carries only the words typed beside them.
  if (nativeChatUploadedFilePaths(text).length > 0) {
    text = normalizeNativeChatPendingText(nativeChatTextWithoutUploadedFiles(text)) || text
  }
  for (const prefix of prefixes ?? pastedImagePathPrefixes(sentImagePaths)) {
    if (text === prefix || text.startsWith(`${prefix} `)) {
      text = text.slice(prefix.length).trimStart()
      if (!text) {
        return nativeChatPendingContentKey({ text: '', imagePaths: sentImagePaths })
      }
      break
    }
  }
  if (text) {
    return `text:${text}`
  }
  const imagePaths = message.blocks
    .filter(isImageRefBlock)
    .map((block) => block.path)
    .filter((path): path is string => Boolean(path))
  const key = nativeChatPendingContentKey({ text: '', imagePaths })
  return key === 'empty' ? null : key
}

export function nativeChatPendingMatchKey(pending: NativeChatPendingOccurrence): string {
  return `${String(pending.afterMessageId)}\0${nativeChatPendingContentKey(pending)}`
}

export function assignNativeChatPendingOccurrence<T extends NativeChatPendingOccurrence>(
  existing: readonly T[],
  entry: T
): T {
  const key = nativeChatPendingMatchKey(entry)
  const matching = existing.filter((candidate) => nativeChatPendingMatchKey(candidate) === key)
  if (matching.length === 0) {
    return entry
  }
  const previousOccurrence = Math.max(
    ...matching.map((candidate, index) => candidate.matchingOccurrence ?? index + 1)
  )
  const first = matching[0]
  // Pruning earlier echoes must not let later identical sends reuse their transcript occurrence, even after paging.
  return {
    ...entry,
    matchingOccurrence: previousOccurrence + 1,
    matchingAfterTimestamp:
      first?.matchingAfterTimestamp ?? first?.afterMessageTimestamp ?? first?.sentAt
  }
}

export function nativeChatPendingMatchingAfter(pending: NativeChatPendingOccurrence): number {
  return pending.matchingAfterTimestamp ?? pending.afterMessageTimestamp ?? pending.sentAt
}

export function nativeChatPendingOccurrence(
  pending: NativeChatPendingOccurrence,
  alreadyConsumed: number
): number {
  return pending.matchingOccurrence ?? alreadyConsumed + 1
}
