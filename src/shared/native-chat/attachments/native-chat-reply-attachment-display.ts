import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { Nodes } from 'mdast'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../agent-session/agent-session-attachments'
import { commentMarkdownParsePlugins } from '../../comment-markdown-parse-plugins'
import {
  blankTextRanges,
  isChatAttachmentStorePath,
  nativeChatAttachmentDisplay,
  nativeChatTextAttachmentParts
} from './native-chat-text-attachment-references'

const STORE_DIR = AGENT_SESSION_ATTACHMENTS_DIR_NAME.toLowerCase()
const REPLY_SCAN = { sentencePunctuation: true }

let parser: ReturnType<typeof createParser> | null = null
function createParser() {
  return (
    unified()
      // Unclosed inline comments would be rescanned quadratically, and hold no code.
      .data('micromarkExtensions', [{ disable: { null: ['htmlText'] } }])
      .use(remarkParse)
      .use(commentMarkdownParsePlugins)
  )
}

type Range = [number, number]
/** HTML code and hidden comments, unless escaped. Attribute lengths are bounded to keep the scan linear. */
const HTML_CODE_OR_COMMENT =
  /(?<!\\)(?:<!--[\s\S]*?(?:-->|$)|<(pre|code)(?:\s(?:"[^"]{0,500}"|'[^']{0,500}'|[^"'<>]){0,500})?>[\s\S]*?(?:<\/\1\s*>|$))/gi

/** Text no file is read from: code as the transcript draws it and hidden comments. Also each emphasis with its markers. */
function scanMarkdown(markdown: string): {
  code: Range[]
  emphasis: { outer: Range; inner: Range }[]
} {
  const code: Range[] = []
  const emphasis: { outer: Range; inner: Range }[] = []
  // The parser drops a byte order mark without counting it.
  const bom = Number(markdown.startsWith('\uFEFF'))
  const rangeOf = (first: Nodes, last: Nodes = first): Range | null => {
    const start = first.position?.start.offset
    const end = last.position?.end.offset
    return start === undefined || end === undefined ? null : [start + bom, end + bom]
  }
  function collect(node: Nodes): void {
    const outer = rangeOf(node)
    if (node.type === 'code' || node.type === 'inlineCode') {
      if (outer) {
        code.push(outer)
      }
      return
    }
    if (!('children' in node)) {
      return
    }
    if (node.type === 'strong' || node.type === 'emphasis' || node.type === 'delete') {
      const first = node.children[0]
      const last = node.children.at(-1)
      const inner = first && last ? rangeOf(first, last) : null
      if (outer && inner) {
        emphasis.push({ outer, inner })
      }
    }
    node.children.forEach(collect)
  }
  parser ??= createParser()
  collect(parser.parse(markdown))
  const prose = blankTextRanges(markdown, code)
  for (const match of prose.matchAll(HTML_CODE_OR_COMMENT)) {
    code.push([match.index, match.index + match[0].length])
  }
  return { code: code.sort((a, b) => a[0] - b[0]), emphasis }
}

/** Drops the markers of emphasis around a stored path: they are neither its name nor whole without it. */
function withoutPathEmphasis(text: string, { code, emphasis }: ReturnType<typeof scanMarkdown>) {
  const prose = blankTextRanges(text, code)
  const markers: { range: Range; gap?: string }[] = []
  for (const { outer, inner } of emphasis) {
    const parts = nativeChatTextAttachmentParts(
      prose.slice(...inner),
      true,
      isChatAttachmentStorePath,
      REPLY_SCAN
    )
    if (parts.some((part) => part.path)) {
      // `**@path**-next`: without the marker, the text would join the name.
      const gap = parts.at(-1)?.path && /^[^\s.,;:!?)\]*_~]/.test(text.slice(outer[1])) ? ' ' : ''
      markers.push({ range: [outer[0], inner[0]] }, { range: [inner[1], outer[1]], gap })
    }
  }
  markers.sort((a, b) => a.range[0] - b.range[0])
  let kept = ''
  let cursor = 0
  for (const { range, gap = '' } of markers) {
    kept += text.slice(cursor, range[0]) + gap
    cursor = range[1]
  }
  return kept + text.slice(cursor)
}

/** An agent reply's cards: files of a chat attachment store only (agents also write `@/alias` imports
 *  in prose), with sentence punctuation after a path kept as text. The transcript and Find share it. */
export function nativeChatReplyAttachmentDisplay(text: string): { text: string; paths: string[] } {
  // Most replies name no stored file; parse only those that may.
  if (!text.includes('@') || !text.toLowerCase().includes(STORE_DIR)) {
    return { text, paths: [] }
  }
  const scan = scanMarkdown(text)
  const plain = withoutPathEmphasis(text, scan)
  const display = nativeChatAttachmentDisplay(plain, isChatAttachmentStorePath, {
    ...REPLY_SCAN,
    codeRanges: plain === text ? scan.code : scanMarkdown(plain).code
  })
  return display.paths.length > 0 ? display : { text, paths: [] }
}
