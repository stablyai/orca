// Finds what a reply's Markdown does not say in its own words, so nothing there names anyone.
import type { Nodes } from 'mdast'
import { memoizeSuccessfulLoad } from '../concurrency/memoize-successful-load'

type MarkdownParser = { parse(value: string): Nodes }

let cachedMarkdownParser: MarkdownParser | null = null

// GFM, as replies render: table cells end inline code at a pipe.
export const loadMarkdownParser = memoizeSuccessfulLoad((): Promise<MarkdownParser> =>
  Promise.all([import('unified'), import('remark-parse'), import('remark-gfm')]).then(
    ([{ unified }, { default: remarkParse }, { default: remarkGfm }]) => {
      cachedMarkdownParser = unified().use(remarkParse).use(remarkGfm)
      return cachedMarkdownParser
    }
  )
)

export const MARKDOWN_CODE: readonly Nodes['type'][] = ['code', 'inlineCode']

const LINK_DATA: readonly Nodes['type'][] = ['definition', 'image', 'imageReference']

type SourceRange = readonly [start: number, end: number]

function extractMarkdownProse(
  markdown: MarkdownParser,
  reply: string,
  types: readonly Nodes['type'][]
): { prose: string; linkData: SourceRange[] } {
  const ranges: [number, number][] = []
  const linkData: SourceRange[] = []
  const pending: Nodes[] = [markdown.parse(reply)]
  for (let node = pending.pop(); node; node = pending.pop()) {
    const { start, end } = node.position ?? {}
    if (types.includes(node.type) && start?.offset !== undefined && end?.offset !== undefined) {
      ranges.push([start.offset, end.offset])
      continue
    }
    if (start?.offset !== undefined && end?.offset !== undefined) {
      if (LINK_DATA.includes(node.type)) {
        linkData.push([start.offset, end.offset])
      } else if (node.type === 'link' || node.type === 'linkReference') {
        // In [@Eve][@Bob] only Eve is shown.
        linkData.push([node.children.at(-1)?.position?.end.offset ?? start.offset, end.offset])
      }
    }
    if ('children' in node) {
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
  return {
    prose: parts.join(''),
    linkData: linkData.toSorted((left, right) => left[0] - right[0])
  }
}

/** `reply` with its Markdown code (fenced, indented, inline) and block quotes, or other `types`,
 *  blanked in place, lines and offsets kept; text with no `@` or `<` names no one. */
export async function blankMarkdown(
  reply: string,
  types?: readonly Nodes['type'][]
): Promise<string> {
  return (await readMarkdownProse(reply, types)).prose
}

/** `blankMarkdown`'s text, and where in it link targets and images sit, in order. Those stay in the
 *  text, as their marks still bound the words beside them. */
export async function readMarkdownProse(
  reply: string,
  types: readonly Nodes['type'][] = [...MARKDOWN_CODE, 'blockquote']
): Promise<{ prose: string; linkData: SourceRange[] }> {
  if (!/[@<]/.test(reply)) {
    return { prose: reply, linkData: [] }
  }
  const markdown = await loadMarkdownParser()
  return extractMarkdownProse(markdown, reply, types)
}

/** Synchronous twin of `readMarkdownProse` once the GFM parser is loaded; null while warming up. */
export function readCachedMarkdownProse(
  reply: string,
  types: readonly Nodes['type'][] = [...MARKDOWN_CODE, 'blockquote']
): { prose: string; linkData: SourceRange[] } | null {
  if (!/[@<]/.test(reply)) {
    return { prose: reply, linkData: [] }
  }
  if (!cachedMarkdownParser) {
    void loadMarkdownParser().catch(() => {})
    return null
  }
  return extractMarkdownProse(cachedMarkdownParser, reply, types)
}
