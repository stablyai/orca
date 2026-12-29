// Finds what a reply's Markdown does not say in its own words, so nothing there names anyone.
import type { Nodes } from 'mdast'
import { memoizeSuccessfulLoad } from '../concurrency/memoize-successful-load'

type MarkdownParser = { parse(value: string): Nodes }

// GFM, as replies render: table cells end inline code at a pipe.
export const loadMarkdownParser = memoizeSuccessfulLoad((): Promise<MarkdownParser> =>
  Promise.all([import('unified'), import('remark-parse'), import('remark-gfm')]).then(
    ([{ unified }, { default: remarkParse }, { default: remarkGfm }]) =>
      unified().use(remarkParse).use(remarkGfm)
  )
)

export const MARKDOWN_CODE: readonly Nodes['type'][] = ['code', 'inlineCode']

type Mask = Nodes['type'] | 'linkTarget'
const REPLY_DATA: readonly Mask[] = [
  ...MARKDOWN_CODE,
  'blockquote',
  'definition',
  'image',
  'imageReference',
  'linkTarget'
]

/** Blank code, quotes and link data in a reply, or just the requested `types`, keeping offsets
 *  and line breaks. Text with no `@` or `<` names no one. */
export async function blankMarkdown(
  reply: string,
  types: readonly Mask[] = REPLY_DATA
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
      // In [@Eve][@Bob] only Eve is named. Keep walking the label for code inside it.
      if (types.includes('linkTarget') && (node.type === 'link' || node.type === 'linkReference')) {
        const from = node.children.at(-1)?.position?.end.offset ?? start?.offset
        if (from !== undefined && end?.offset !== undefined && from < end.offset) {
          ranges.push([from, end.offset])
        }
      }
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
