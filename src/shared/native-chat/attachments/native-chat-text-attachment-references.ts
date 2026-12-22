import { hasBinaryFileExtension } from '../../file-preview/binary-file-extensions'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../agent-session/agent-session-attachments'
import {
  getMarkdownFenceRanges,
  type MarkdownFenceRanges
} from '../../markdown/markdown-fence-scanner'
import { indexBacktickRuns } from '../transcript/images/native-chat-sent-image-prompt-markers'

export function isCommittedChatAttachmentCandidate(path: string): boolean {
  return !hasBinaryFileExtension(path) && isChatAttachmentStorePath(path)
}

/** POSIX, drive-letter or UNC: a path that names a file on whichever host it is read on. */
export function isAbsoluteChatPath(path: string): boolean {
  return /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path)
}

/** An absolute path to a committed file in a chat attachment store, of any kind. */
export function isChatAttachmentStorePath(path: string): boolean {
  return (
    isAbsoluteChatPath(path) &&
    new RegExp(
      `(?:^|[\\\\/])${AGENT_SESSION_ATTACHMENTS_DIR_NAME}[\\\\/][0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[\\\\/][^\\\\/]+$`,
      'i'
    ).test(path) &&
    path.split(/[\\/]/).at(-1) !== '.upload.part'
  )
}

export type ChatAttachmentPart = { text: string; path?: string }
type AttachmentScanOptions = {
  /** Prose writers end a sentence right after a path: an unquoted token leaves that punctuation as text. */
  sentencePunctuation?: boolean
  /** Code the caller's markdown parse found, sorted; the line scan below misses indented and quoted blocks. */
  codeRanges?: MarkdownFenceRanges
}
const SENTENCE_PUNCTUATION = /[.,;:!?)\]]+$/

/** Discover exact source tokens independently of their presentation. */
export function nativeChatTextAttachmentParts(
  text: string,
  structured: boolean,
  acceptPath: (path: string) => boolean = isCommittedChatAttachmentCandidate,
  options: AttachmentScanOptions = {}
): ChatAttachmentPart[] {
  if (!structured) {
    return [{ text }]
  }
  const parts: ChatAttachmentPart[] = []
  const pattern = /@"(?:\\"|[^"])*"|@'[^']*'|@[^\s]+/g
  let end = 0
  for (const match of text.matchAll(pattern)) {
    let token = match[0]
    if (token.length > 8192) {
      continue
    }
    const quoted = token[1] === '"' || token[1] === "'"
    let path = quoted
      ? token[1] === '"'
        ? token.slice(2, -1).replace(/\\"/g, '"')
        : token.slice(2, -1)
      : token.slice(1)
    const bare =
      !quoted && options.sentencePunctuation ? path.replace(SENTENCE_PUNCTUATION, '') : path
    if (bare !== path && acceptPath(bare)) {
      path = bare
      token = `@${bare}`
    } else if (!acceptPath(path)) {
      continue
    }
    if (match.index > end) {
      parts.push({ text: text.slice(end, match.index) })
    }
    parts.push({ text: token, path })
    end = match.index + token.length
  }
  if (end < text.length) {
    parts.push({ text: text.slice(end) })
  }
  return parts.length ? parts : [{ text }]
}

export function chatTextAttachmentName(path: string, pastedText = 'Pasted text'): string {
  const name = path.split(/[\\/]/).at(-1) ?? path
  return /^orca-paste-.*\.txt$/.test(name) ? pastedText : name
}

/** A reply card's name as Find counts it; null for a pasted text, whose card shows a translated label. */
export function nativeChatFindCardName(path: string): string | null {
  return chatTextAttachmentName(path, '') || null
}

const EDGE_BLANK_LINES = /^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g

export function isAttachmentCardPath(path: string): boolean {
  return (
    isChatAttachmentStorePath(path) || (isAbsoluteChatPath(path) && /\.[a-z0-9]{1,10}$/i.test(path))
  )
}

/** The text with these ranges, sorted by start, turned to spaces, so offsets still match. */
export function blankTextRanges(text: string, ranges: MarkdownFenceRanges): string {
  if (ranges.length === 0) {
    return text
  }
  const chunks: string[] = []
  let cursor = 0
  for (const [start, end] of ranges) {
    const nextStart = Math.max(cursor, start)
    if (end > nextStart) {
      if (nextStart > cursor) {
        chunks.push(text.slice(cursor, nextStart))
      }
      chunks.push(' '.repeat(end - nextStart))
      cursor = end
    }
  }
  if (cursor < text.length) {
    chunks.push(text.slice(cursor))
  }
  return chunks.join('')
}

function scanAttachmentParts(
  text: string,
  acceptPath: (path: string) => boolean = isAttachmentCardPath,
  options: AttachmentScanOptions = {}
): ChatAttachmentPart[] | null {
  if (!text.includes('@')) {
    return null
  }
  // Code quotes `@/alias` imports; blank fences then code spans so those aren't taken for files.
  const known = options.codeRanges ? blankTextRanges(text, options.codeRanges) : text
  let prose = blankTextRanges(known, getMarkdownFenceRanges(known))
  if (prose.includes('`')) {
    const runs = indexBacktickRuns(prose)
    const chunks: string[] = []
    let pos = 0
    for (const { 0: ticks, index } of prose.matchAll(/`+/g)) {
      const closeEnd = index >= pos ? runs.findClosing(index, ticks.length) : -1
      if (closeEnd !== -1) {
        if (index > pos) {
          chunks.push(prose.slice(pos, index))
        }
        chunks.push(' '.repeat(closeEnd - index))
        pos = closeEnd
      }
    }
    if (pos > 0) {
      if (pos < prose.length) {
        chunks.push(prose.slice(pos))
      }
      prose = chunks.join('')
    }
  }
  return nativeChatTextAttachmentParts(prose, true, acceptPath, options)
}

export type ChatAttachmentSpan = { start: number; end: number; token: string; path: string }

/** Accepted `@` attachment spans outside markdown fences and inline code spans, in source order. */
export function nativeChatAttachmentSpans(
  text: string,
  acceptPath: (path: string) => boolean = isAttachmentCardPath
): ChatAttachmentSpan[] {
  const parts = scanAttachmentParts(text, acceptPath)
  if (!parts) {
    return []
  }
  const spans: ChatAttachmentSpan[] = []
  let offset = 0
  for (const part of parts) {
    const end = offset + part.text.length
    if (part.path) {
      spans.push({ start: offset, end, token: part.text, path: part.path })
    }
    offset = end
  }
  return spans
}

/** Carded attachment paths and the display text with their `@` tokens dropped (single scan). */
export function nativeChatAttachmentDisplay(
  text: string,
  acceptPath: (path: string) => boolean = isAttachmentCardPath,
  options: AttachmentScanOptions = {}
): { text: string; paths: string[] } {
  const parts = scanAttachmentParts(text, acceptPath, options)
  if (!parts) {
    return { text, paths: [] }
  }
  const seen = new Set<string>()
  const touchedLines = new Set<number>()
  let stripped = ''
  let offset = 0
  let line = 0
  let justDropped = false
  for (const part of parts) {
    const nextOffset = offset + part.text.length
    if (part.path) {
      seen.add(part.path)
      touchedLines.add(line)
      justDropped = true
    } else {
      const chunk = text.slice(offset, nextOffset)
      if (options.sentencePunctuation && justDropped && /^[.,;:!?)\]]/.test(chunk)) {
        // "See @path." reads "See." once the token is a card.
        stripped = stripped.replace(/[ \t]+$/, '')
      }
      stripped +=
        justDropped && (stripped === '' || /[ \t\n]$/.test(stripped))
          ? chunk.replace(/^[ \t]+/, '')
          : chunk
      justDropped = false
      for (let i = chunk.indexOf('\n'); i !== -1; i = chunk.indexOf('\n', i + 1)) {
        line += 1
      }
    }
    offset = nextOffset
  }
  if (seen.size === 0) {
    return { text, paths: [] }
  }
  const display = stripped
    .split('\n')
    .flatMap((entry, index) => {
      if (!touchedLines.has(index)) {
        return [entry]
      }
      const tidied = entry.replace(/\r$/, '').trim()
      const leftover = options.sentencePunctuation && /^[.,;:!?)\]]+$/.test(tidied)
      return tidied && !leftover ? [tidied] : []
    })
    .join('\n')
    .replace(EDGE_BLANK_LINES, '')
  return { text: display, paths: [...seen] }
}

/** Display text with every carded `@` attachment token dropped and surrounding whitespace tidied. */
export function stripNativeChatAttachmentTokens(text: string): string {
  return nativeChatAttachmentDisplay(text).text
}

/** Every file a message attaches, of any type: an `@` reference to an absolute file path, outside code. */
export function nativeChatAttachmentPaths(text: string): string[] {
  const parts = scanAttachmentParts(text)
  return parts ? [...new Set(parts.flatMap((part) => (part.path ? [part.path] : [])))] : []
}
