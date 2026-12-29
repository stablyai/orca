import type { VFile } from 'vfile'

type MarkdownNode = {
  type: string
  value?: string
  position?: { start: { offset?: number }; end: { offset?: number } }
  children?: MarkdownNode[]
}

/** The typed text of a one-word `_word_` or `__word__`, or null for any other node. */
function underscoredWord(node: MarkdownNode, source: string): string | null {
  const mark = node.type === 'strong' ? '__' : node.type === 'emphasis' ? '_' : null
  const start = node.position?.start.offset
  const child = node.children?.length === 1 ? node.children[0] : undefined
  if (!mark || start === undefined || source[start] !== '_' || child?.type !== 'text') {
    return null
  }
  const word = child.value ?? ''
  return /\s/.test(word) ? null : `${mark}${word}${mark}`
}

function touchesPathSeparator(previous?: MarkdownNode, next?: MarkdownNode): boolean {
  const before = previous?.type === 'text' ? previous.value?.at(-1) : undefined
  const after = next?.type === 'text' ? next.value?.[0] : undefined
  return before === '/' || before === '\\' || after === '/' || after === '\\'
}

function keepPathUnderscores(parent: MarkdownNode, source: string): void {
  const siblings = parent.children
  if (!siblings) {
    return
  }
  const children: MarkdownNode[] = []
  let joinsNext = false
  siblings.forEach((node, index) => {
    const literal = touchesPathSeparator(siblings[index - 1], siblings[index + 1])
      ? underscoredWord(node, source)
      : null
    const text = literal ?? (joinsNext && node.type === 'text' ? node.value : undefined)
    joinsNext = literal !== null
    if (text === undefined) {
      keepPathUnderscores(node, source)
      children.push(node)
      return
    }
    // One text node, because file links and Find read each text node alone.
    const before = children.at(-1)?.type === 'text' ? children.pop() : undefined
    const start = before ? before.position?.start : node.position?.start
    children.push({
      type: 'text',
      value: `${before?.value ?? ''}${text}`,
      position: start && node.position ? { start, end: node.position.end } : undefined
    })
  })
  parent.children = children
}

/** Keeps `src/__tests__/x.ts` as typed, as the composer and the phone do. */
export function remarkLiteralPathUnderscores(): (tree: MarkdownNode, file: VFile) => void {
  return (tree, file) => {
    // Markdown offsets exclude a leading byte order mark.
    const source = String(file).replace(/^\uFEFF/, '')
    if (source.includes('_')) {
      keepPathUnderscores(tree, source)
    }
  }
}
