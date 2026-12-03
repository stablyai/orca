const COPY_EDGE_SKIP_SELECTOR =
  '.select-none, .sr-only, [aria-hidden="true"], [data-native-chat-secret], button, input, script, style, svg'
const REPLACED_COPY_TAGS = new Set(['BR', 'IMG', 'HR', 'VIDEO', 'AUDIO', 'CANVAS'])

type CopyEdge = { node: Node; offset: number }
type CopyEdges = { start: CopyEdge | null; end: CopyEdge | null }

export function clampSelectionToSelectableContent(selection: Selection, root: Element): void {
  if (selection.rangeCount !== 1 || selection.isCollapsed) {
    return
  }
  const range = selection.getRangeAt(0)
  const ancestor = range.commonAncestorContainer
  if (ancestor !== root && !root.contains(ancestor)) {
    return
  }
  const edge = selectableCopyEdge(range, ancestor, root)
  if (
    !edge ||
    (range.startContainer === edge.start.node &&
      range.startOffset === edge.start.offset &&
      range.endContainer === edge.end.node &&
      range.endOffset === edge.end.offset)
  ) {
    return
  }
  const clamped = root.ownerDocument.createRange()
  clamped.setStart(edge.start.node, edge.start.offset)
  clamped.setEnd(edge.end.node, edge.end.offset)
  selection.removeAllRanges()
  selection.addRange(clamped)
}

function selectableCopyEdge(
  range: Range,
  ancestor: Node,
  root: Element
): { start: CopyEdge; end: CopyEdge } | null {
  if (copyHostUnselectable(ancestor, root)) {
    return null
  }
  const found: CopyEdges = { start: null, end: null }
  if (ancestor instanceof Text) {
    noteCopyNode(ancestor, range, false, found)
  } else {
    noteCopyChildren(ancestor, range, false, found)
  }
  return found.start && found.end ? { start: found.start, end: found.end } : null
}

function noteCopyChildren(parent: Node, range: Range, contained: boolean, found: CopyEdges): void {
  if (contained) {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      noteCopyNode(child, range, true, found)
    }
    return
  }
  const start = boundaryChild(parent, range.startContainer, range.startOffset)
  const end = boundaryChild(parent, range.endContainer, range.endOffset)
  const stop = end && !end.partial ? end.child : null
  for (let child = start ? start.child : parent.firstChild; child && child !== stop;) {
    const onEdge =
      (start?.partial === true && child === start.child) ||
      (end?.partial === true && child === end.child)
    noteCopyNode(child, range, !onEdge, found)
    child = end?.partial === true && child === end.child ? null : child.nextSibling
  }
}

function boundaryChild(
  parent: Node,
  container: Node,
  offset: number
): { child: Node | null; partial: boolean } | undefined {
  if (container === parent) {
    return { child: parent.childNodes[offset] ?? null, partial: false }
  }
  let child: Node | null = container
  while (child && child.parentNode !== parent) {
    child = child.parentNode
  }
  return child ? { child, partial: true } : undefined
}

function noteCopyNode(node: Node, range: Range, contained: boolean, found: CopyEdges): void {
  if (node instanceof Text) {
    const start = !contained && node === range.startContainer ? range.startOffset : 0
    const end = !contained && node === range.endContainer ? range.endOffset : node.length
    if (start < end) {
      noteCopyEdge(found, { node, offset: start }, { node, offset: end })
    }
    return
  }
  if (!(node instanceof Element) || unselectableCopyElement(node)) {
    return
  }
  if (REPLACED_COPY_TAGS.has(node.tagName)) {
    const parent = node.parentNode
    const index = parent ? childIndex(parent, node) : -1
    if (parent && index >= 0 && (contained || replacedCopyCovered(range, node))) {
      noteCopyEdge(found, { node: parent, offset: index }, { node: parent, offset: index + 1 })
    }
    return
  }
  noteCopyChildren(node, range, contained, found)
}

function noteCopyEdge(found: CopyEdges, start: CopyEdge, end: CopyEdge): void {
  if (!found.start) {
    found.start = start
  }
  found.end = end
}

function copyHostUnselectable(node: Node, root: Element): boolean {
  const host = node instanceof Element ? node : node.parentElement
  for (let element = host; element; element = element.parentElement) {
    if (unselectableCopyElement(element)) {
      return true
    }
    if (element === root) {
      return false
    }
  }
  return false
}

function unselectableCopyElement(element: Element): boolean {
  return element.matches(COPY_EDGE_SKIP_SELECTOR) || getComputedStyle(element).userSelect === 'none'
}

function replacedCopyCovered(range: Range, element: Element): boolean {
  const cover = element.ownerDocument.createRange()
  cover.selectNode(element)
  return (
    range.compareBoundaryPoints(Range.START_TO_END, cover) > 0 &&
    range.compareBoundaryPoints(Range.END_TO_START, cover) < 0
  )
}

function childIndex(parent: Node, child: Node): number {
  let index = 0
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (node === child) {
      return index
    }
    index += 1
  }
  return -1
}
