import type { PhrasingContent } from 'mdast'
import type { Extension } from 'mdast-util-from-markdown'

// GFM consumes a pipe escape even inside backticks.
export function escapedTableCode(value: string): string | undefined {
  if (!value.includes('\\|')) {
    return undefined
  }
  const escaped = value.replace(/[^\p{L}\p{N} ]/gu, (char) => `&#${char.codePointAt(0)};`)
  return `<code>${escaped}</code>`
}

function restoreCode(nodes: PhrasingContent[], source: string, offset: number): void {
  for (const [index, open] of nodes.entries()) {
    if (open.type === 'link') {
      restoreCode(open.children, source, offset)
    }
    if (open.type !== 'html' || open.value !== '<code>') {
      continue
    }
    const text = nodes[index + 1]
    const close = nodes[index + 2]
    if (text?.type !== 'text' || close?.type !== 'html' || close.value !== '</code>') {
      continue
    }
    const start = open.position?.start
    const end = close.position?.end
    if (start?.offset === undefined || end?.offset === undefined) {
      continue
    }
    if (source.slice(start.offset - offset, end.offset - offset) === escapedTableCode(text.value)) {
      nodes.splice(index, 3, { type: 'inlineCode', value: text.value, position: { start, end } })
    }
  }
}

// Restore only the exact emitted form before GFM autolinks the decoded text.
export const escapedTableCodeFromMarkdown: Extension = {
  exit: {
    tableContent(token) {
      const cell = this.stack.at(-1)
      if (
        cell?.type === 'tableCell' &&
        cell.children.some((node) => node.type === 'html' || node.type === 'link')
      ) {
        restoreCode(cell.children, this.sliceSerialize(token), token.start.offset)
      }
    }
  }
}
