import { hasBinaryFileExtension } from '../../file-preview/binary-file-extensions'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../agent-session/agent-session-attachments'

export function isCommittedChatAttachmentCandidate(path: string): boolean {
  return !hasBinaryFileExtension(path) && isChatAttachmentStorePath(path)
}

/** An absolute path to a committed file in a chat attachment store, of any kind. */
export function isChatAttachmentStorePath(path: string): boolean {
  return (
    /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path) &&
    new RegExp(
      `(?:^|[\\\\/])${AGENT_SESSION_ATTACHMENTS_DIR_NAME}[\\\\/][0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[\\\\/][^\\\\/]+$`,
      'i'
    ).test(path) &&
    path.split(/[\\/]/).at(-1) !== '.upload.part'
  )
}

export type ChatAttachmentPart = { text: string; path?: string }

/** Longest `@` reference read as a file path; longer ones stay plain text. */
const MAX_REFERENCE_LENGTH = 8192

/** Every `@` reference in `text`, quoted or not, of any length, with the path it names. */
export function* nativeChatTextReferences(
  text: string
): Generator<{ index: number; token: string; path: string }> {
  for (const match of text.matchAll(/@"(?:\\"|[^"])*"|@'[^']*'|@[^\s]+/g)) {
    const token = match[0]
    const quoted = token[1] === '"' || token[1] === "'"
    const path = quoted
      ? token[1] === '"'
        ? token.slice(2, -1).replace(/\\"/g, '"')
        : token.slice(2, -1)
      : token.slice(1)
    yield { index: match.index, token, path }
  }
}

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
  let end = 0
  for (const { index, token, path } of nativeChatTextReferences(text)) {
    if (token.length > MAX_REFERENCE_LENGTH || !acceptPath(path)) {
      continue
    }
    if (index > end) {
      parts.push({ text: text.slice(end, index) })
    }
    parts.push({ text: token, path })
    end = index + token.length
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

export function nativeChatTextAttachmentPaths(text: string): string[] {
  return [
    ...new Set(
      nativeChatTextAttachmentParts(text, true).flatMap((part) => (part.path ? [part.path] : []))
    )
  ]
}
