import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { Nodes } from 'mdast'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../agent-session/agent-session-attachments'
import { commentMarkdownParsePlugins } from '../../comment-markdown-parse-plugins'
import {
  isChatAttachmentStorePath,
  nativeChatAttachmentDisplay
} from './native-chat-text-attachment-references'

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

/** Every code block and span as the transcript parses them: indented, or inside quotes and lists too. */
function markdownCodeRanges(markdown: string): [number, number][] {
  const ranges: [number, number][] = []
  // The parser drops a byte order mark without counting it.
  const bom = Number(markdown.startsWith('\uFEFF'))
  function collect(node: Nodes): void {
    if (node.type === 'code' || node.type === 'inlineCode') {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start !== undefined && end !== undefined) {
        ranges.push([start + bom, end + bom])
      }
    } else if ('children' in node) {
      node.children.forEach(collect)
    }
  }
  parser ??= createParser()
  collect(parser.parse(markdown))
  return ranges
}

/** An agent reply's cards: files of a chat attachment store only (agents also write `@/alias` imports
 *  in prose), with sentence punctuation after a path kept as text. The transcript and Find share it. */
export function nativeChatReplyAttachmentDisplay(text: string): { text: string; paths: string[] } {
  // Most replies name no stored file; parse only those that may.
  if (!text.includes('@') || !text.toLowerCase().includes(AGENT_SESSION_ATTACHMENTS_DIR_NAME)) {
    return { text, paths: [] }
  }
  return nativeChatAttachmentDisplay(text, isChatAttachmentStorePath, {
    sentencePunctuation: true,
    codeRanges: markdownCodeRanges(text)
  })
}
