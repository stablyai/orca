import type { Root } from 'mdast'

type MarkdownNode = {
  type: string
  value?: string
  children?: MarkdownNode[]
}

function hasLineBreak(value: string): boolean {
  return value.includes('\n') || value.includes('\r')
}

function appendTextWithBreaks(value: string, out: MarkdownNode[]): void {
  let start = 0
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code !== 10 && code !== 13) {
      continue
    }
    if (index > start) {
      out.push({ type: 'text', value: value.slice(start, index) })
    }
    out.push({ type: 'break' })
    // Treat CRLF as a single break, matching remark-breaks / mdast-util-newline-to-break.
    if (code === 13 && value.charCodeAt(index + 1) === 10) {
      index++
    }
    start = index + 1
  }
  if (start < value.length) {
    out.push({ type: 'text', value: value.slice(start) })
  }
}

function replaceLineBreaks(root: MarkdownNode): void {
  const stack: MarkdownNode[] = [root]
  while (stack.length > 0) {
    const parent = stack.pop()
    const children = parent?.children
    if (!children) {
      continue
    }
    let next: MarkdownNode[] | null = null
    for (let index = 0; index < children.length; index++) {
      const child = children[index]
      if (!child) {
        continue
      }
      if (child.type === 'text' && child.value !== undefined && hasLineBreak(child.value)) {
        if (next === null) {
          next = children.slice(0, index)
        }
        appendTextWithBreaks(child.value, next)
        continue
      }
      if (next !== null) {
        next.push(child)
      }
      if (child.children) {
        stack.push(child)
      }
    }
    if (next !== null) {
      parent.children = next
    }
  }
}

// Replaces remark-breaks (mdast-util-find-and-replace) whose splice(...nodes) overflows V8's argument stack on large single paragraphs.
export function remarkLineBreaks(): (tree: Root) => void {
  return (tree) => replaceLineBreaks(tree)
}
