import { NATIVE_CHAT_QUOTED_FILE_REFERENCE } from '../native-chat/input/composer/agent-image-paste'

// A parsed reply's code and block quotes come blanked already; its quoted strings stay data.
const QUOTED_STRINGS = /\u201c|"[^"\n]*"/gu
// Code and quoted prose is data, never an address; blanked to keep every offset in place.
const UNADDRESSED_PROSE =
  /```[\s\S]*?(?:```|(?![\s\S]))|~~~[\s\S]*?(?:~~~|(?![\s\S]))|`[^`\n]*`|^[ \t]*>.*$|\u201c|"[^"\n]*"/gmu
// A file's `@path`, as drops and attachments write it, is data too. A quoted one is blanked first,
// so a stray quote before it never pairs with its opening quote.
const QUOTED_FILE_REFERENCES = new RegExp(NATIVE_CHAT_QUOTED_FILE_REFERENCE, 'gu')
// A rooted one shares a left-to-right pass with prose, so whichever span opens first owns its
// closing quote or backtick.
const withFileReferences = (unaddressed: RegExp) =>
  new RegExp(`@(?:[\\\\/~]|[a-zA-Z]:[\\\\/])\\S*|${unaddressed.source}`, 'gmu')
const UNADDRESSED_TEXT = withFileReferences(UNADDRESSED_PROSE)
const UNADDRESSED_REPLY = withFileReferences(QUOTED_STRINGS)

export function maskGroupMentionData(text: string, reply: boolean): string {
  return maskProse(
    text.replace(QUOTED_FILE_REFERENCES, (span) => ' '.repeat(span.length)),
    reply ? UNADDRESSED_REPLY : UNADDRESSED_TEXT
  )
}

function maskProse(source: string, pattern: RegExp): string {
  // Repeated unmatched opening quotes must not scan the rest of a draft on every match.
  const lastClose = source.lastIndexOf('\u201d')
  let visible = ''
  let from = 0
  pattern.lastIndex = 0
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    const start = match.index
    if (match[0] === '\u201c') {
      if (start > lastClose) {
        continue
      }
      pattern.lastIndex = source.indexOf('\u201d', start + 1) + 1
    }
    visible += source.slice(from, start) + ' '.repeat(pattern.lastIndex - start)
    from = pattern.lastIndex
  }
  return visible + source.slice(from)
}

// A picked name's tab takes one space on mobile. Leave tabs in code and quoted text alone.
export function botGroupMentionDisplayText(text: string): string {
  if (!text.includes('\t') || !text.includes('@')) {
    return text
  }
  const visible = maskProse(text, UNADDRESSED_TEXT)
  let shown = ''
  let from = 0
  for (const match of visible.matchAll(/(?<![\p{L}\p{N}_.@])@[^\s\p{Cc}][^\p{Cc}]{0,63}\t/gu)) {
    const tab = match.index + match[0].length - 1
    shown += `${text.slice(from, tab)} `
    from = tab + 1
  }
  return shown + text.slice(from)
}
