import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { Nodes } from 'mdast'
import { remarkMarkdownParseBounds } from './markdown-parse-bounds'

const COMMENT_OPEN = '<!--'
const ESCAPED_OPEN = '&lt;!--'
const MAX_UNCLOSED_OPENERS = 64
const BLANK_LINE = /((?:\r?\n|\r(?!\n))[ \t]*(?:\r\n?|\n))/

function boundProse(markdown: string, start: number, escaped: (offset: number) => void): string {
  return markdown
    .split(BLANK_LINE)
    .map((block) => {
      const open = block.indexOf(COMMENT_OPEN, Math.max(0, block.lastIndexOf('-->')))
      const tail = open === -1 ? '' : block.slice(open)
      const blockStart = start
      start += block.length
      if (tail.split(COMMENT_OPEN, MAX_UNCLOSED_OPENERS + 2).length <= MAX_UNCLOSED_OPENERS + 1) {
        return block
      }
      return (
        block.slice(0, open) +
        tail.replaceAll(COMMENT_OPEN, (_opener, at: number) => {
          escaped(blockStart + open + at)
          return ESCAPED_OPEN
        })
      )
    })
    .join('')
}

// Find nested fences without asking the parser to rescan the unclosed inline comments.
const fenceParser = unified()
  .use(remarkParse)
  .use(remarkMarkdownParseBounds)
  .data('micromarkExtensions', [{ disable: { null: ['htmlText'] } }])

function findCodeFences(markdown: string): [number, number][] {
  const fences: [number, number][] = []
  const bom = Number(markdown.startsWith('\uFEFF'))
  function collect(node: Nodes): void {
    if (node.type === 'code') {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start !== undefined && end !== undefined && /[`~]/.test(markdown[start + bom])) {
        fences.push([start + bom, end + bom])
      }
    } else if ('children' in node) {
      node.children.forEach(collect)
    }
  }
  collect(fenceParser.parse(markdown))
  return fences
}

/** Escape excessive unclosed openers so the parser cannot rescan the same prose quadratically. */
export function guardMarkdownHtmlComments(
  markdown: string,
  offset?: number
): { markdown: string; offset: number | undefined } {
  if (markdown.split(COMMENT_OPEN, MAX_UNCLOSED_OPENERS + 2).length <= MAX_UNCLOSED_OPENERS + 1) {
    return { markdown, offset }
  }
  const fences = /`{3}|~{3}/.test(markdown) ? findCodeFences(markdown) : []
  const chunks: string[] = []
  let shift = 0
  const escaped = (at: number): void => {
    if (offset !== undefined && at < offset) {
      shift += ESCAPED_OPEN.length - COMMENT_OPEN.length
    }
  }
  let cursor = 0
  for (const [start, end] of fences) {
    chunks.push(
      boundProse(markdown.slice(cursor, start), cursor, escaped),
      markdown.slice(start, end)
    )
    cursor = end
  }
  chunks.push(boundProse(markdown.slice(cursor), cursor, escaped))
  return { markdown: chunks.join(''), offset: offset === undefined ? undefined : offset + shift }
}

export function boundUnclosedHtmlComments(markdown: string): string {
  return guardMarkdownHtmlComments(markdown).markdown
}
