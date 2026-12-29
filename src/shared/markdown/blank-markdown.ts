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

const LINK_DATA: readonly Nodes['type'][] = ['definition', 'image', 'imageReference']

/** `reply` with its Markdown code (fenced, indented, inline) and block quotes, or other `types`,
 *  blanked in place, lines and offsets kept; text with no `@` or `<` names no one. Without `types`
 *  its link targets and images lose only their `@`: their marks still bound the words beside them. */
export async function blankMarkdown(
  reply: string,
  types?: readonly Nodes['type'][]
): Promise<string> {
  if (!/[@<]/.test(reply)) {
    return reply
  }
  const markdown = await loadMarkdownParser()
  const blanked = types ?? [...MARKDOWN_CODE, 'blockquote']
  const ranges: [start: number, end: number, blank: RegExp][] = []
  const pending: Nodes[] = [markdown.parse(reply)]
  for (let node = pending.pop(); node; node = pending.pop()) {
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start === undefined || end === undefined) {
      continue
    }
    if (blanked.includes(node.type)) {
      ranges.push([start, end, /[^\n]/g])
    } else if (!types && LINK_DATA.includes(node.type)) {
      ranges.push([start, end, /@/g])
    } else if ('children' in node) {
      // In [@Eve][@Bob] only Eve is named. Keep walking the label for code inside it.
      if (!types && (node.type === 'link' || node.type === 'linkReference')) {
        ranges.push([node.children.at(-1)?.position?.end.offset ?? start, end, /@/g])
      }
      for (const child of node.children) {
        pending.push(child)
      }
    }
  }
  // Masked nodes never nest (their children are not walked), so one pass in source order builds it.
  const parts: string[] = []
  let cursor = 0
  for (const [start, end, blank] of ranges.toSorted((left, right) => left[0] - right[0])) {
    // One space per UTF-16 unit, so masked offsets index the original reply.
    parts.push(reply.slice(cursor, start), reply.slice(start, end).replace(blank, ' '))
    cursor = end
  }
  parts.push(reply.slice(cursor))
  return parts.join('')
}
