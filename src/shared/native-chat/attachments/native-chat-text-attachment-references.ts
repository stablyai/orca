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

const REFERENCE_TOKEN = /@"(?:\\"|[^"])*"|@'[^']*'|@[^\s]+/g

const UPLOAD_ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'

// A terminal chat writes the stored file's path as typed text: POSIX spaces escaped with a backslash, a Windows path as it is, in double quotes when it has a space.
const REFERENCE_OR_PLAIN_UPLOAD_PATH = new RegExp(
  [
    REFERENCE_TOKEN.source,
    `"[a-z]:\\\\[^"]*?${AGENT_SESSION_ATTACHMENTS_DIR_NAME}\\\\${UPLOAD_ID}\\\\[^"\\\\]+"`,
    `[a-z]:\\\\[^\\s"]*?${AGENT_SESSION_ATTACHMENTS_DIR_NAME}\\\\${UPLOAD_ID}\\\\[^\\s"\\\\]+`,
    `(?:[a-z]:)?/(?:\\\\.|[^\\s\\\\])*?${AGENT_SESSION_ATTACHMENTS_DIR_NAME}/${UPLOAD_ID}/(?:\\\\.|[^\\s\\\\/])+`
  ].join('|'),
  'gi'
)

function plainUploadPath(token: string): string {
  if (token.startsWith('"')) {
    return token.slice(1, -1)
  }
  return /^[a-z]:\\/i.test(token) ? token : token.replace(/\\(.)/g, '$1')
}

function referencedPath(token: string): string {
  if (token[1] === '"') {
    return token.slice(2, -1).replace(/\\"/g, '"')
  }
  return token[1] === "'" ? token.slice(2, -1) : token.slice(1)
}

export type ChatAttachmentPart = { text: string; path?: string }
/** Discover exact source tokens independently of their presentation. */
export function nativeChatTextAttachmentParts(
  text: string,
  structured: boolean,
  acceptPath: (path: string) => boolean = isCommittedChatAttachmentCandidate,
  plainUploadPaths = false
): ChatAttachmentPart[] {
  if (!structured) {
    return [{ text }]
  }
  const parts: ChatAttachmentPart[] = []
  const pattern = plainUploadPaths ? REFERENCE_OR_PLAIN_UPLOAD_PATH : REFERENCE_TOKEN
  let end = 0
  for (const match of text.matchAll(pattern)) {
    const token = match[0]
    if (token.length > 8192) {
      continue
    }
    const path = token.startsWith('@') ? referencedPath(token) : plainUploadPath(token)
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

/** Every uploaded file a message references, binary or text, in first-seen order. */
export function nativeChatUploadedFilePaths(text: string): string[] {
  return [
    ...new Set(
      nativeChatTextAttachmentParts(text, true, isChatAttachmentStorePath, true).flatMap((part) =>
        part.path ? [part.path] : []
      )
    )
  ]
}

/** The message text without its uploaded-file reference tokens, which the transcript draws as file chips. */
export function nativeChatTextWithoutUploadedFiles(text: string): string {
  return nativeChatTextAttachmentParts(text, true, isChatAttachmentStorePath, true)
    .filter((part) => part.path === undefined)
    .map((part) => part.text)
    .join('')
    .trim()
}
