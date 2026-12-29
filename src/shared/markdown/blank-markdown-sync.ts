// Synchronous CommonMark code-block finder matching how desktop chat messages render code blocks.
import type { Nodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

type CodeBlockParser = { parse(value: string): Nodes }

// Disable all inline constructs: we only extract CommonMark `code` blocks (fenced and indented).
const INLINE_CONSTRUCTS = [
  'attention',
  'autolink',
  'characterEscape',
  'characterReference',
  'codeText',
  'hardBreakEscape',
  'htmlText',
  'labelStartImage',
  'labelStartLink',
  'labelEnd'
]

let parser: CodeBlockParser | undefined

function getCodeBlockParser(): CodeBlockParser {
  parser ??= unified()
    .use(remarkParse)
    .data('micromarkExtensions', [{ disable: { null: INLINE_CONSTRUCTS } }])
  return parser
}

/** Finds CommonMark code blocks (fenced and indented) in `source` synchronously as UTF-16
 *  `[start, end, fenced]` ranges, preserving an optional leading UTF-8 BOM. */
export function findMarkdownCodeBlocks(
  source: string
): [start: number, end: number, fenced: boolean][] {
  const bom = Number(source.startsWith('\uFEFF'))
  const text = bom ? source.slice(1) : source
  const ranges: [number, number, boolean][] = []
  const pending: Nodes[] = [getCodeBlockParser().parse(text)]
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.type === 'code') {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start !== undefined && end !== undefined && end > start) {
        ranges.push([bom + start, bom + end, text[start] === '`' || text[start] === '~'])
      }
    } else if ('children' in node) {
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        pending.push(node.children[i])
      }
    }
  }
  return ranges
}
