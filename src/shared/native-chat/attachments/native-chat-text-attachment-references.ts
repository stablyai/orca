import { hasBinaryFileExtension } from '../../file-preview/binary-file-extensions'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../agent-session/agent-session-attachments'
import { getMarkdownFenceRanges } from '../../markdown/markdown-fence-scanner'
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
/** Discover exact source tokens independently of their presentation. */
export function nativeChatTextAttachmentParts(
  text: string,
  structured: boolean,
  acceptPath: (path: string) => boolean = isCommittedChatAttachmentCandidate,
  maxTokenLength = 8192
): ChatAttachmentPart[] {
  if (!structured) {
    return [{ text }]
  }
  const parts: ChatAttachmentPart[] = []
  const pattern = /@"(?:\\"|[^"])*"|@'[^']*'|@[^\s]+/g
  let end = 0
  for (const match of text.matchAll(pattern)) {
    const token = match[0]
    if (token.length > maxTokenLength) {
      continue
    }
    const quoted = token[1] === '"' || token[1] === "'"
    const path = quoted
      ? token[1] === '"'
        ? token.slice(2, -1).replace(/\\"/g, '"')
        : token.slice(2, -1)
      : token.slice(1)
    if (!acceptPath(path)) {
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

export function chatPromptTextWithoutAttachments(text: string, forNaming = false): string {
  if (!text.includes('@')) {
    return text
  }
  let result = ''
  let offset = 0
  // Oversized tokens must also be removed, otherwise they pass through as plain text.
  for (const part of nativeChatTextAttachmentParts(text, true, () => true, text.length)) {
    const previous = text[offset - 1]
    offset += part.text.length
    if (!part.path) {
      result += part.text
      continue
    }
    const path = part.path.replace(/^@+/, '')
    // A quoted import like '@/lib' is a module alias.
    const alias =
      previous &&
      /['"`]/.test(previous) &&
      part.text.startsWith('@/') &&
      !isChatAttachmentStorePath(path)
    if (alias || (!isAbsoluteChatPath(path) && !/^(?:file:|~\/)/i.test(path))) {
      // Naming CLIs can expand even a bare @README with tools disabled.
      result += forNaming && !(previous && /\w/.test(previous)) ? path : part.text
    } else {
      // A status preview can end inside a quoted path containing spaces.
      const quote = part.text[1]
      if (
        (quote === '"' || quote === "'") &&
        (!part.text.endsWith(quote) || part.text.endsWith('\\"'))
      ) {
        break
      }
    }
  }
  return result
}

export function chatTextAttachmentName(path: string, pastedText = 'Pasted text'): string {
  const name = path.split(/[\\/]/).at(-1) ?? path
  return /^orca-paste-.*\.txt$/.test(name) ? pastedText : name
}

const EDGE_BLANK_LINES = /^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g

export function isAttachmentCardPath(path: string): boolean {
  return (
    isChatAttachmentStorePath(path) || (isAbsoluteChatPath(path) && /\.[a-z0-9]{1,10}$/i.test(path))
  )
}

function scanAttachmentParts(
  text: string,
  acceptPath: (path: string) => boolean = isAttachmentCardPath
): ChatAttachmentPart[] | null {
  if (!text.includes('@')) {
    return null
  }
  // Code quotes `@/alias` imports; blank fences then code spans so those aren't taken for files.
  const fenceRanges = getMarkdownFenceRanges(text)
  let prose = text
  if (fenceRanges.length > 0) {
    const chunks: string[] = []
    let cursor = 0
    for (const [start, end] of fenceRanges) {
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
    prose = chunks.join('')
  }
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
  return nativeChatTextAttachmentParts(prose, true, acceptPath)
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
  acceptPath: (path: string) => boolean = isAttachmentCardPath
): { text: string; paths: string[] } {
  const parts = scanAttachmentParts(text, acceptPath)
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
      return tidied ? [tidied] : []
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
