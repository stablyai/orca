import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../agent-session/agent-session-attachments'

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
export function chatAttachmentParts(
  text: string,
  acceptPath: (path: string) => boolean,
  maxTokenLength = 8192
): ChatAttachmentPart[] {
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

type KnownPaths = Pick<ReadonlySet<string>, 'has' | 'keys' | 'size'>

/** The known path an unquoted token starts with, when what follows can't continue a file name. */
function leadingKnownPath(token: string, known: readonly string[]): string | undefined {
  let longest: string | undefined
  for (const path of known) {
    if (
      path.length > (longest?.length ?? 0) &&
      token.startsWith(path) &&
      /^\.*(?:[^\w./\\-]|$)/.test(token.slice(path.length))
    ) {
      longest = path
    }
  }
  return longest
}

/** `chatAttachmentParts` for known files, which also finds one with text typed against its reference. */
export function knownChatAttachmentParts(text: string, known: KnownPaths): ChatAttachmentPart[] {
  if (!known.size) {
    return [{ text }]
  }
  const paths = [...known.keys()]
  const shortest = Math.min(...paths.map((path) => path.length))
  const startsWithKnown = (token: string): boolean =>
    token.length >= shortest && paths.some((path) => token.startsWith(path))
  return chatAttachmentParts(text, startsWithKnown).flatMap((part) => {
    if (!part.path || known.has(part.path)) {
      return [part]
    }
    const parts: ChatAttachmentPart[] = []
    let rest = part.text
    while (/^@[^"']/.test(rest)) {
      const path = leadingKnownPath(rest.slice(1), paths)
      if (!path) {
        break
      }
      const next = rest.indexOf('@', path.length + 1)
      const end = next === -1 ? rest.length : next
      parts.push({ text: `@${path}`, path }, { text: rest.slice(path.length + 1, end) })
      rest = rest.slice(end)
    }
    return [...parts, { text: rest }].filter((entry) => entry.text)
  })
}

export function chatPromptTextWithoutAttachments(
  text: string,
  mode: 'naming' | 'preview' | 'clipped-preview'
): string {
  if (!text.includes('@')) {
    return text
  }
  let result = ''
  let offset = 0
  // Oversized tokens must also be removed, otherwise they pass through as plain text.
  for (const part of chatAttachmentParts(text, () => true, text.length)) {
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
      result += mode === 'naming' && !(previous && /\w/.test(previous)) ? path : part.text
    } else {
      const quote = part.text[1]
      // An escaped quote may be embedded in a clipped POSIX path. Windows folders can end in a backslash.
      const cutAtEscape =
        mode === 'clipped-preview' && path.startsWith('/') && part.text.endsWith('\\"')
      if ((quote === '"' || quote === "'") && (!part.text.endsWith(quote) || cutAtEscape)) {
        break
      }
    }
  }
  return result
}
