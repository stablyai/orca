import {
  applyEdits,
  format,
  modify,
  parseTree,
  type Edit,
  type FormattingOptions,
  type ModificationOptions,
  type Node,
  type ParseError,
  type Segment
} from '../jsonc/jsonc'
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
      at += 2
      while (at < text.length && text[at] !== '\n' && text[at] !== '\r') {
        at += 1
      }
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

function hasShadowedKeyAlongPath(tree: Node | undefined, path: readonly Segment[]): boolean {
  let node = tree
  for (const segment of path) {
    if (!node) {
      return false
    }
    if (typeof segment === 'string') {
      if (node.type !== 'object') {
        return false
      }
      let matches = 0
      let active: Node | undefined
      for (const property of node.children ?? []) {
        if (property.children?.[0]?.value === segment) {
          matches += 1
          active = property.children[1]
        }
      }
      if (matches > 1) {
        return true
      }
      node = active
    } else {
      node =
        node.type === 'array' && Number.isInteger(segment) && segment >= 0
          ? node.children?.[segment]
          : undefined
    }
  }
  return false
}

function applyFormattedEdit(
  text: string,
  edit: Edit,
  formattingOptions: FormattingOptions | undefined
): string {
  const newText = applyEdits(text, [edit])
  if (!formattingOptions) {
    return newText
  }
  let begin = edit.offset
  let end = edit.offset + edit.content.length
  if (edit.length === 0 || edit.content.length === 0) {
    while (begin > 0 && newText[begin - 1] !== '\n' && newText[begin - 1] !== '\r') {
      begin -= 1
    }
    while (end < newText.length && newText[end] !== '\n' && newText[end] !== '\r') {
      end += 1
    }
  }
  return applyEdits(
    newText,
    format(
      newText,
      { offset: begin, length: end - begin },
      { ...formattingOptions, keepLines: false }
    )
  )
}

function editActiveJsoncNode(
  text: string,
  tree: Node,
  originalPath: readonly Segment[],
  originalValue: unknown,
  options: ModificationOptions
): string {
  const path = [...originalPath]
  let value = originalValue
  let parent: Node | undefined
  let lastSegment: Segment | undefined
  while (path.length > 0) {
    lastSegment = path.pop()
    parent = findActiveJsonNode(tree, path)
    if (parent === undefined) {
      value = typeof lastSegment === 'string' ? { [lastSegment]: value } : [value]
    } else {
      break
    }
  }
  if (!parent || lastSegment === undefined) {
    return applyFormattedEdit(
      text,
      { offset: tree.offset, length: tree.length, content: JSON.stringify(value) },
      options.formattingOptions
    )
  }
  let edit: Edit
  if (parent.type === 'object' && typeof lastSegment === 'string') {
    const existing = findActiveJsonNode(parent, [lastSegment])
    if (existing !== undefined) {
      edit = { offset: existing.offset, length: existing.length, content: JSON.stringify(value) }
    } else {
      const children = parent.children ?? []
      const newProperty = `${JSON.stringify(lastSegment)}: ${JSON.stringify(value)}`
      if (children.length > 0) {
        const previous = children.at(-1)!
        edit = { offset: previous.offset + previous.length, length: 0, content: `,${newProperty}` }
      } else {
        edit = { offset: parent.offset + 1, length: 0, content: newProperty }
      }
    }
  } else if (parent.type === 'array' && typeof lastSegment === 'number') {
    const children = parent.children ?? []
    const serialized = JSON.stringify(value)
    if (lastSegment === -1) {
      if (children.length === 0) {
        edit = { offset: parent.offset + 1, length: 0, content: serialized }
      } else {
        const previous = children.at(-1)!
        edit = { offset: previous.offset + previous.length, length: 0, content: `,${serialized}` }
      }
    } else if (!options.isArrayInsertion && lastSegment >= 0 && lastSegment < children.length) {
      const target = children[lastSegment]!
      edit = { offset: target.offset, length: target.length, content: serialized }
    } else if (children.length === 0 || lastSegment <= 0) {
      edit = {
        offset: parent.offset + 1,
        length: 0,
        content: children.length === 0 ? serialized : `${serialized},`
      }
    } else {
      const previous = children[Math.min(lastSegment, children.length) - 1]!
      edit = { offset: previous.offset + previous.length, length: 0, content: `,${serialized}` }
    }
  } else {
    throw new Error(
      `Can not add ${typeof lastSegment !== 'number' ? 'index' : 'property'} to parent of type ${parent.type}`
    )
  }
  return applyFormattedEdit(text, edit, options.formattingOptions)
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
  const errors: ParseError[] = []
  const tree = parseTree(text, errors, { allowTrailingComma: true })
  if (value === undefined) {
    if (path.length === 0 || errors.length > 0 || !tree) {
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

  // ParseErrorCode.ValueExpected (4) is the only expected error on empty/comment-only input.
  if (
    errors.length > 0 &&
    (skipTrivia(text, 0) !== text.length || errors.some((error) => error.error !== 4))
  ) {
    return raw
  }

  const isMinified =
    Boolean(tree && (tree.children?.length ?? 0) > 0) && !/[\r\n]/.test(text.trim())
  const effectiveOptions: ModificationOptions = isMinified
    ? { ...options, formattingOptions: undefined }
    : options && 'formattingOptions' in options
      ? options
      : { ...options, formattingOptions: DEFAULT_FORMATTING }
  if (errors.length === 0 && tree && hasShadowedKeyAlongPath(tree, path)) {
    return bom + editActiveJsoncNode(text, tree, path, value, effectiveOptions)
  }
  return bom + applyEdits(text, modify(text, [...path], value, effectiveOptions))
}
