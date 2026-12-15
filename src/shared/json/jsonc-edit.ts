import {
  applyEdits,
  modify,
  parseTree,
  type FormattingOptions,
  type ModificationOptions,
  type Node,
  type ParseError,
  type Segment
} from 'jsonc-parser'
import { splitByteOrderMark } from '../text/byte-order-mark'

const DEFAULT_FORMATTING: FormattingOptions = { insertSpaces: true, tabSize: 2 }

/** Match JSONC value parsing: the last property with a name is the active one. */
export function findActiveJsonNode(
  tree: Node | undefined,
  path: readonly Segment[]
): Node | undefined {
  let node = tree
  for (const segment of path) {
    if (typeof segment === 'string') {
      node =
        node?.type === 'object'
          ? node.children?.findLast((property) => property.children?.[0]?.value === segment)
              ?.children?.[1]
          : undefined
    } else {
      node =
        node?.type === 'array' && Number.isInteger(segment) && segment >= 0
          ? node.children?.[segment]
          : undefined
    }
  }
  return node
}

/** The offset of the first character after spaces and comments from `index`. */
export function skipTrivia(text: string, index: number): number {
  let at = index
  while (at < text.length) {
    if (/\s/.test(text[at]!)) {
      at += 1
    } else if (text.startsWith('//', at)) {
      const end = text.indexOf('\n', at)
      at = end === -1 ? text.length : end
    } else if (text.startsWith('/*', at)) {
      const end = text.indexOf('*/', at + 2)
      at = end === -1 ? text.length : end + 2
    } else {
      break
    }
  }
  return at
}

/** Widens [start, end) to its whole lines when nothing else shares them. */
function wholeLines(text: string, start: number, end: number): [number, number] {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1
  const newline = text.indexOf('\n', end)
  const lineEnd = newline === -1 ? text.length : newline + 1
  const before = text.slice(lineStart, start)
  const after = text.slice(end, lineEnd)
  return before.trim() === '' && after.trim() === '' ? [lineStart, lineEnd] : [start, end]
}

/**
 * Removes `node`, an object property or array element, with one separating comma, keeping the
 * comments around it. `previous` is its preceding sibling, whose comma goes when `node` is last.
 */
export function removeJsonNode(text: string, node: Node, previous: Node | undefined): string {
  const start = node.offset
  const end = node.offset + node.length
  const afterValue = skipTrivia(text, end)
  if (text[afterValue] === ',' || !previous) {
    const comma = text[afterValue] === ',' ? afterValue : -1
    // A comment between the value and its comma stays; only the comma itself goes.
    const commentBeforeComma = comma !== -1 && text.slice(end, comma).trim() !== ''
    const [from, lineEnd] = wholeLines(
      text,
      start,
      comma === -1 || commentBeforeComma ? end : comma + 1
    )
    let to = lineEnd
    // Inline, the text around it keeps one space, not two.
    while (from === start && (text[to] === ' ' || text[to] === '\t')) {
      to += 1
    }
    return commentBeforeComma
      ? text.slice(0, from) + text.slice(to, comma) + text.slice(comma + 1)
      : text.slice(0, from) + text.slice(to)
  }
  // The last property: its comma is the one after the previous property.
  const comma = skipTrivia(text, previous.offset + previous.length)
  if (text[comma] !== ',') {
    return text
  }
  if (/^\s*$/.test(text.slice(comma + 1, start))) {
    return text.slice(0, comma) + text.slice(end)
  }
  const [from, to] = wholeLines(text, start, end)
  return text.slice(0, comma) + text.slice(comma + 1, from) + text.slice(to)
}

/**
 * Edits a JSONC value at `path` while preserving leading UTF-8 BOM, comments, trailing commas, and
 * compact single-line layouts. Passing `value === undefined` removes the target via `removeJsonNode`.
 */
export function editJsoncPath(
  raw: string,
  path: readonly Segment[],
  value: unknown,
  options?: ModificationOptions
): string {
  const { bom, text } = splitByteOrderMark(raw)
  if (value === undefined) {
    if (path.length === 0) {
      return raw
    }
    const errors: ParseError[] = []
    const tree = parseTree(text, errors, { allowTrailingComma: true })
    if (errors.length > 0 || !tree) {
      return raw
    }
    const parent = findActiveJsonNode(tree, path.slice(0, -1))
    const last = path.at(-1)!
    if (parent?.type === 'object' && typeof last === 'string') {
      const siblings = parent.children ?? []
      const index = siblings.findLastIndex((property) => property.children?.[0]?.value === last)
      return index === -1 ? raw : bom + removeJsonNode(text, siblings[index]!, siblings[index - 1])
    }
    if (parent?.type === 'array' && typeof last === 'number') {
      const siblings = parent.children ?? []
      return Number.isInteger(last) && last >= 0 && last < siblings.length
        ? bom + removeJsonNode(text, siblings[last]!, siblings[last - 1])
        : raw
    }
    return raw
  }

  const trimmed = text.trim()
  const isMinified = trimmed !== '' && trimmed !== '{}' && !/[\r\n]/.test(trimmed)
  const effectiveOptions: ModificationOptions = isMinified
    ? { ...options, formattingOptions: undefined }
    : options && 'formattingOptions' in options
      ? options
      : { ...options, formattingOptions: DEFAULT_FORMATTING }
  return bom + applyEdits(text, modify(text, [...path], value, effectiveOptions))
}
