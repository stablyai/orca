import { INDENTED_CODE } from '../../markdown/markdown-code-span-scanner'
import { getMarkdownFenceRanges } from '../../markdown/markdown-fence-scanner'
import { createMarkdownIndentedCodeCursor } from '../../markdown/markdown-indented-code-cursor'
import { NATIVE_CHAT_QUOTED_FILE_REFERENCE } from '../../native-chat/input/composer/agent-image-paste'
import { mentionStarts } from './bot-group-mention-starts'

// A parsed reply's code and block quotes come blanked already; its quoted strings stay data.
const QUOTED_STRINGS = /\u201c|"[^"\n]*"/gu
// Code and quoted prose is data, never an address; blanked to keep every offset in place.
// A fence opens on a line of its own or in a list. Keep the single-line ~~~ ... ~~~ shorthand.
const UNADDRESSED_PROSE =
  /(?=```|~~~)(?<=(?<prefix>^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*))(?:~{3,}(?!~)[^\r\n]*?~~~|(?<fence>`{3,}(?!`)(?![^\r\n]*`)|~{3,}))|```[\s\S]*?(?:```|(?![\s\S]))|(?<!`)``(?!`)[^\n]*?(?<!`)``(?!`)|`[^`\n]*`|^[ \t]*>.*$|\u201c|"[^"\n]*"/gmu
// A closing line may carry an explicit address, as in "``` @Alice please check".
const FENCE_END = /^([ \t]*)(`{3,}|~{3,})(?=[ \t]*(?:$|@))/gm
// A file's `@path`, as drops and attachments write it, is data too. A quoted one is blanked first,
// so a stray quote before it never pairs with its opening quote.
const QUOTED_FILE_REFERENCES = new RegExp(NATIVE_CHAT_QUOTED_FILE_REFERENCE, 'gu')
// In pasted JSON, escaped quotes come in pairs inside one string; a lone one ends a Windows folder
// (`"C:\dir\"`), which the plain quote rule covers. Never restart at an unfinished string's escapes.
const ESCAPED_STRING =
  /(?<!\\)"(?:(?:[^"\\\n]|\\[^"\n])*\\"(?:[^"\\\n]|\\[^"\n])*\\")*(?:[^"\\\n]|\\[^"\n])*"/u
// A rooted one shares a left-to-right pass with prose, so whichever span opens first owns its
// closing quote or backtick.
const withFileReferences = (unaddressed: RegExp) =>
  new RegExp(
    `@(?:[\\\\/~]|[a-zA-Z]:[\\\\/])\\S*|${ESCAPED_STRING.source}|${unaddressed.source}`,
    'gmu'
  )
const UNADDRESSED_TEXT = withFileReferences(UNADDRESSED_PROSE)
const UNADDRESSED_REPLY = withFileReferences(QUOTED_STRINGS)
const INDENTED_LINE = new RegExp(`${INDENTED_CODE.source}.*`, 'gm')
// Only a blank line ends a quote: indented text right under one continues it.
const LEADING_QUOTE = /^\s*(?:(?:>.*\r?\n[ \t]*)+\r?\n\s*)*/u
const blank = (span: string) => ' '.repeat(span.length)

// A send trims leading spaces, including after a reply's quote. List continuations own their indent.
function indentedCode(text: string) {
  const words = text.replace(LEADING_QUOTE, '')
  const first = text.length - words.length
  let inCode: ReturnType<typeof createMarkdownIndentedCodeCursor> | undefined
  const contains = (offset: number) => {
    if (offset <= first) {
      return false
    }
    inCode ??= createMarkdownIndentedCodeCursor(words, getMarkdownFenceRanges(words))
    return inCode(offset - first)
  }
  return { first, contains }
}

function blankInIndentedCode(text: string, tokens: RegExp): string {
  const code = indentedCode(text)
  return text.replace(INDENTED_LINE, (line, offset: number) =>
    code.contains(offset) ? line.replace(tokens, ' ') : line
  )
}

// Run before image markers go: the spaces they leave are no indent.
export function blankIndentedMentions(text: string): string {
  return blankInIndentedCode(text, /@/g)
}

export function maskGroupMentionData(text: string, reply: boolean): string {
  // A quote in a code example cannot open or close a multiline quote in the surrounding prose.
  const prose =
    !reply && text.includes('\u201c') ? blankInIndentedCode(text, /[\u201c\u201d]/gu) : text
  return maskProse(
    prose.replace(QUOTED_FILE_REFERENCES, blank),
    reply ? UNADDRESSED_REPLY : UNADDRESSED_TEXT
  )
}

function fenceEnd(source: string, from: number, marker: string, prefix: string): number {
  // A list can indent its closing line beyond the three spaces allowed at top level.
  const topLevel = /^ {0,3}$/.test(prefix)
  FENCE_END.lastIndex = from
  for (let end = FENCE_END.exec(source); end; end = FENCE_END.exec(source)) {
    if (end[2].startsWith(marker) && (!topLevel || !INDENTED_CODE.test(end[1]))) {
      return FENCE_END.lastIndex
    }
  }
  return source.length
}

function maskProse(source: string, pattern: RegExp): string {
  // Repeated unmatched opening quotes must not scan the rest of a draft on every match.
  const lastClose = source.lastIndexOf('\u201d')
  let code: ReturnType<typeof indentedCode> | undefined
  let visible = ''
  let from = 0
  pattern.lastIndex = 0
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    const start = match.index
    if (match.groups?.fence) {
      const { fence, prefix } = match.groups
      if (INDENTED_CODE.test(prefix)) {
        code ??= indentedCode(source)
        if (code.contains(start - prefix.length)) {
          continue
        }
      }
      pattern.lastIndex = fenceEnd(
        source,
        pattern.lastIndex,
        fence,
        start === code?.first ? '' : prefix
      )
    } else if (match[0].startsWith('```')) {
      code ??= indentedCode(source)
      if (code.contains(start)) {
        // A literal marker in code must not consume the next block's opening fence.
        pattern.lastIndex = start + 3
        continue
      }
    } else if (match[0] === '\u201c') {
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

// Native tab stops can leave no gap after a name. Keep the original tab for copying and delivery.
export function botGroupMentionDisplayText(text: string): string {
  if (!text.includes('\t') || !text.includes('@')) {
    return text
  }
  const visible = maskGroupMentionData(blankIndentedMentions(text), false)
  let shown = ''
  let from = 0
  for (const { start, inLink } of mentionStarts(visible)) {
    if (inLink || start < from) {
      continue
    }
    const tab = visible.slice(start, start + 66).search(/[\p{Cc}]/u)
    if (tab > 1 && visible[start + tab] === '\t') {
      shown += `${text.slice(from, start + tab)} `
      from = start + tab + 1
    }
  }
  return shown + text.slice(from)
}
