import { hasBinaryFileExtension } from '../../file-preview/binary-file-extensions'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../agent-session/agent-session-attachments'
import { getMarkdownFenceRanges } from '../../markdown/markdown-fence-scanner'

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
  acceptPath: (path: string) => boolean = isCommittedChatAttachmentCandidate
): ChatAttachmentPart[] {
  if (!structured) {
    return [{ text }]
  }
  const parts: ChatAttachmentPart[] = []
  const pattern = /@"(?:\\"|[^"])*"|@'[^']*'|@[^\s]+/g
  let end = 0
  for (const match of text.matchAll(pattern)) {
    const token = match[0]
    if (token.length > 8192) {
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

export function chatTextAttachmentName(path: string, pastedText = 'Pasted text'): string {
  const name = path.split(/[\\/]/).at(-1) ?? path
  return /^orca-paste-.*\.txt$/.test(name) ? pastedText : name
}

const TRAILING_HSPACE = /[ \t]+$/
const LEADING_HSPACE = /^[ \t]+/
const ENDS_WITH_NEWLINE = /\r?\n$/
const ENDS_WITH_BLANK_LINE = /\r?\n[ \t]*\r?\n$/
const STARTS_WITH_NEWLINE = /^\r?\n/
const LEADING_BLANK_LINES = /^(?:[ \t]*\r?\n)+/
const TRAILING_BLANK_LINES = /(?:\r?\n[ \t]*)+$/

function isAttachmentCardPath(path: string): boolean {
  return (
    isChatAttachmentStorePath(path) || (isAbsoluteChatPath(path) && /\.[a-z0-9]{1,10}$/i.test(path))
  )
}

function scanAttachmentParts(text: string): ChatAttachmentPart[] | null {
  if (!text.includes('@')) {
    return null
  }
  // Code quotes `@/alias` imports; blank it so those aren't taken for files.
  let prose = text.replace(/`[^`\n]*`/g, (code) => ' '.repeat(code.length))
  for (const [start, end] of getMarkdownFenceRanges(text)) {
    prose = prose.slice(0, start) + ' '.repeat(end - start) + prose.slice(end)
  }
  return nativeChatTextAttachmentParts(prose, true, isAttachmentCardPath)
}

function joinAcrossRemovedToken(left: string, right: string, isLast: boolean): string {
  const leftTrimmed = left.replace(TRAILING_HSPACE, '')
  const rightTrimmed = right.replace(LEADING_HSPACE, '')
  const leftAtLineStart = leftTrimmed === '' || ENDS_WITH_NEWLINE.test(leftTrimmed)
  const rightAtLineEnd = rightTrimmed === '' || STARTS_WITH_NEWLINE.test(rightTrimmed)

  if (leftAtLineStart && rightAtLineEnd) {
    if (leftTrimmed === '') {
      return rightTrimmed.replace(LEADING_BLANK_LINES, '')
    }
    if (rightTrimmed === '') {
      return isLast ? leftTrimmed.replace(TRAILING_BLANK_LINES, '') : leftTrimmed
    }
    const afterLine = rightTrimmed.replace(STARTS_WITH_NEWLINE, '')
    return ENDS_WITH_BLANK_LINE.test(leftTrimmed)
      ? leftTrimmed + afterLine.replace(LEADING_BLANK_LINES, '')
      : leftTrimmed + afterLine
  }
  if (leftAtLineStart) {
    return leftTrimmed + rightTrimmed
  }
  if (rightAtLineEnd) {
    if (rightTrimmed === '' && !isLast) {
      return left.length > leftTrimmed.length || right.length > 0 ? `${leftTrimmed} ` : leftTrimmed
    }
    return leftTrimmed + rightTrimmed
  }
  const hadSpace = left.length > leftTrimmed.length || right.length > rightTrimmed.length
  return hadSpace ? `${leftTrimmed} ${rightTrimmed}` : leftTrimmed + rightTrimmed
}

/** Carded attachment paths and the display text with their `@` tokens dropped (single scan). */
export function nativeChatAttachmentDisplay(text: string): { text: string; paths: string[] } {
  const parts = scanAttachmentParts(text)
  if (!parts) {
    return { text, paths: [] }
  }
  const seen = new Set<string>()
  const kept: string[] = []
  let offset = 0
  let current = ''
  for (const part of parts) {
    const nextOffset = offset + part.text.length
    if (part.path) {
      seen.add(part.path)
      kept.push(current)
      current = ''
    } else {
      current += text.slice(offset, nextOffset)
    }
    offset = nextOffset
  }
  if (seen.size === 0) {
    return { text, paths: [] }
  }
  kept.push(current)
  let display = kept[0] ?? ''
  for (let i = 1; i < kept.length; i += 1) {
    display = joinAcrossRemovedToken(display, kept[i]!, i === kept.length - 1)
  }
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
