import type { Nodes } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { MarkdownStructure } from './native-chat-markdown-structure'

const parser = unified().use(remarkParse).use(remarkGfm)

type Placed = { node: Nodes; parent: Nodes | null; from: number; to: number }

// The line keys ask about the same text several times per key press.
let last: { text: string; nodes: Placed[] } | null = null

/** Every node of the text with its place and parent, as the preview's parser reads it. */
function placedNodes(text: string): Placed[] {
  if (last?.text === text) {
    return last.nodes
  }
  // A bare CR is a line break to the parser but not to the editor; same length keeps offsets.
  const queue: { node: Nodes; parent: Nodes | null }[] = [
    { node: parser.parse(text.replaceAll('\r', ' ')), parent: null }
  ]
  const nodes: Placed[] = []
  for (let at = 0; at < queue.length; at++) {
    const { node, parent } = queue[at]
    const from = node.position?.start.offset
    const to = node.position?.end.offset
    if (from !== undefined && to !== undefined) {
      nodes.push({ node, parent, from, to })
    }
    if ('children' in node) {
      queue.push(...node.children.map((child) => ({ node: child, parent: node })))
    }
  }
  last = { text, nodes }
  return nodes
}

function lineStart(text: string, offset: number): number {
  return text.lastIndexOf('\n', offset - 1) + 1
}

/** The starts of the lines that open a list item. */
export function listItemLineStarts(text: string): Set<number> {
  return new Set(
    placedNodes(text)
      .filter(({ node }) => node.type === 'listItem')
      .map(({ from }) => lineStart(text, from))
  )
}

/** Whether the line at `start` belongs to an HTML block, where Markdown is only HTML text. */
export function inHtmlBlock(text: string, start: number): boolean {
  return placedNodes(text).some(
    ({ node, parent, from, to }) =>
      node.type === 'html' &&
      // Inline HTML sits in a paragraph, heading or cell; a block's parent is a container.
      (parent?.type === 'root' || parent?.type === 'blockquote' || parent?.type === 'listItem') &&
      lineStart(text, from) <= start &&
      start <= to
  )
}

/** Whether the line at `start` begins inside a code span that an earlier line opens. */
export function inCodeSpan(text: string, start: number): boolean {
  return placedNodes(text).some(
    ({ node, from, to }) => node.type === 'inlineCode' && from < start && start < to
  )
}

/** Every code block, code span and piece of HTML, in order, as the parser reads them, with every
 *  heading and rule: a line put under a heading's text, or taken from above an underline, would
 *  turn a setext heading into a paragraph and a rule, or a paragraph into a heading. */
export function literalText(text: string): string {
  return JSON.stringify(
    placedNodes(text).flatMap(({ node }) =>
      node.type === 'code' || node.type === 'inlineCode' || node.type === 'html'
        ? [`${node.type}:${node.value}`]
        : node.type === 'heading' || node.type === 'thematicBreak'
          ? [node.type]
          : []
    )
  )
}

/** The starts of the lines the tables or code blocks of the text cover. */
export function blockLines(text: string, type: 'table' | 'code'): Set<number> {
  const starts = new Set<number>()
  for (const { node, from, to } of placedNodes(text)) {
    if (node.type !== type) {
      continue
    }
    for (let start = lineStart(text, from); start <= to;) {
      starts.add(start)
      const newline = text.indexOf('\n', start)
      start = newline === -1 ? Infinity : newline + 1
    }
  }
  return starts
}

/** The text's structure as the preview's parser reads it, for the desktop's line keys. */
export const parsedStructure: MarkdownStructure = {
  listItemLineStarts,
  inHtmlBlock,
  inCodeSpan,
  literalText,
  blockLines
}
