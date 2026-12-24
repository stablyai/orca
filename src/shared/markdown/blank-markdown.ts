// Finds what a reply's Markdown does not say in its own words, so nothing there names anyone.
import type { Nodes } from 'mdast'

type MarkdownParser = { parse(value: string): Nodes }
let markdownLoader: Promise<MarkdownParser> | null = null

// GFM, as replies render: table cells end inline code at a pipe.
export function loadMarkdownParser(): Promise<MarkdownParser> {
  markdownLoader ??= Promise.all([import('unified'), import('remark-parse'), import('remark-gfm')])
    .then(([{ unified }, { default: remarkParse }, { default: remarkGfm }]) =>
      unified().use(remarkParse).use(remarkGfm)
    )
    .catch((error: unknown) => {
      markdownLoader = null
      throw error
    })
  return markdownLoader
}

export const MARKDOWN_CODE: readonly Nodes['type'][] = ['code', 'inlineCode']

/** `reply` with its Markdown code (fenced, indented, inline) and block quotes, or other `types`,
 *  blanked in place, lines and offsets kept; text with no `@` or `<` names no one. */
export async function blankMarkdown(
  reply: string,
  types: readonly Nodes['type'][] = [...MARKDOWN_CODE, 'blockquote']
): Promise<string> {
  if (!/[@<]/.test(reply)) {
    return reply
  }
  const markdown = await loadMarkdownParser()
  const ranges: [number, number][] = []
  const pending: Nodes[] = [markdown.parse(reply)]
  for (let node = pending.pop(); node; node = pending.pop()) {
    const { start, end } = node.position ?? {}
    if (types.includes(node.type) && start?.offset !== undefined && end?.offset !== undefined) {
      ranges.push([start.offset, end.offset])
    } else if ('children' in node) {
      for (const child of node.children) {
        pending.push(child)
      }
    }
  }
  // Masked nodes never nest (their children are not walked), so one pass in source order builds it.
  const parts: string[] = []
  let cursor = 0
  for (const [start, end] of ranges.toSorted((left, right) => left[0] - right[0])) {
    // One space per UTF-16 unit, so masked offsets index the original reply.
    const blank = reply
      .slice(start, end)
      .split('\n')
      .map((line) => ' '.repeat(line.length))
      .join('\n')
    parts.push(reply.slice(cursor, start), blank)
    cursor = end
  }
  parts.push(reply.slice(cursor))
  return parts.join('')
}
