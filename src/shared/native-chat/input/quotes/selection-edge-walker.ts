import {
  createStyleCaches,
  elementPreservesNewlines,
  enclosingClosedDetailsBody,
  isClosedDetails,
  isCollapsibleWhitespaceOnly,
  isHiddenLeaf,
  isSelectableElement,
  rowHasNonBlankText,
  type StyleCaches
} from './selection-dom-visibility'
import {
  firstCandidateFromStart,
  lastCandidateFromEnd,
  walkBackwardInRange,
  walkForwardInRange
} from './selection-range-traversal'

export { createStyleCaches, walkBackwardInRange, walkForwardInRange, type StyleCaches }

export type BoundaryEdge = {
  /** Text node or Element (`<br>`, `<img>`, `<hr>`, empty `<td>`/`<th>`). Position resolved lazily on clamp. */
  node: Text | Element
  textOffset: number
  element: Element
  preservesNewlines?: boolean
  slice: string
}

export function rangeTouchesRoot(range: Range, root: Element): boolean {
  return (
    root.contains(range.startContainer) ||
    root.contains(range.endContainer) ||
    range.intersectsNode(root)
  )
}

export function resolveEdgeClampPoint(
  edge: BoundaryEdge,
  side: 'start' | 'end'
): { node: Node; offset: number } | null {
  if (edge.node instanceof Text) {
    return { node: edge.node, offset: edge.textOffset }
  }
  if (edge.node.tagName === 'TD' || edge.node.tagName === 'TH') {
    return { node: edge.node, offset: 0 }
  }
  const parent = edge.node.parentNode
  if (!parent) {
    return null
  }
  const index = childIndexOf(edge.node)
  return { node: parent, offset: side === 'start' ? index : index + 1 }
}

// Triple-click ranges can end outside the reply; check selected text edges instead of range endpoints.
export function selectedTextEdges(
  range: Range,
  caches: StyleCaches = createStyleCaches()
): { first: Text; last: Text } | null {
  const first = findFirstEdge(range, caches, false, false)
  if (!first || !(first.node instanceof Text)) {
    return null
  }
  const last = findLastEdge(range, caches, false, false)
  return last && last.node instanceof Text ? { first: first.node, last: last.node } : null
}

/** True when all visible selected content lies inside `root`, even if a range endpoint overshot outside it. */
export function selectionContentBelongsToRoot(
  selection: Selection,
  root: Element,
  caches: StyleCaches = createStyleCaches()
): boolean {
  if (selection.isCollapsed || selection.rangeCount !== 1) {
    return false
  }
  const range = selection.getRangeAt(0)
  if (root.contains(range.startContainer) && root.contains(range.endContainer)) {
    return true
  }
  if (!rangeTouchesRoot(range, root)) {
    return false
  }
  const first = findFirstEdge(range, caches, true, false)
  if (!first || !root.contains(first.element)) {
    return false
  }
  const last = findLastEdge(range, caches, true, false)
  return last !== null && root.contains(last.element)
}

/** Cloned range intersected with `root`'s contents once all visible selected content is verified inside `root`, preserving in-root endpoints (SVG equations, trailing empty table cells). */
export function boundedRangeInRoot(
  range: Range,
  root: Element,
  caches: StyleCaches = createStyleCaches()
): Range | null {
  if (range.collapsed || !rangeTouchesRoot(range, root)) {
    return null
  }
  const first = findFirstEdge(range, caches, true, false)
  if (!first || !root.contains(first.element)) {
    return null
  }
  const last = findLastEdge(range, caches, true, false)
  if (!last || !root.contains(last.element)) {
    return null
  }
  const bounded = range.cloneRange()
  if (!root.contains(range.startContainer)) {
    bounded.setStart(root, 0)
  }
  if (!root.contains(range.endContainer)) {
    bounded.setEnd(root, root.childNodes.length)
  }
  return bounded
}

export function findFirstEdge(
  range: Range,
  caches: StyleCaches,
  includeNonText: boolean,
  allowLeadingEmptyCell: boolean
): BoundaryEdge | null {
  if (range.collapsed) {
    return null
  }
  const container = range.commonAncestorContainer
  if (container instanceof Text) {
    return edgeFromNode(container, range, caches, 'start', includeNonText, false)
  }
  if (
    range.startContainer instanceof Text &&
    range.startOffset < range.startContainer.length &&
    enclosingClosedDetailsBody(range.startContainer, caches) === null
  ) {
    const direct = edgeFromNode(range.startContainer, range, caches, 'start', false, false)
    if (direct) {
      return direct
    }
  }
  const startNode = firstCandidateFromStart(range, container)
  if (!startNode) {
    return null
  }
  let found: BoundaryEdge | null = null
  walkForwardInRange(range, startNode, caches, (node) => {
    const edge = edgeFromNode(node, range, caches, 'start', includeNonText, allowLeadingEmptyCell)
    if (edge) {
      found = edge
      return true
    }
    return false
  })
  return found
}

export function findLastEdge(
  range: Range,
  caches: StyleCaches,
  includeNonText: boolean,
  allowTrailingEmptyCell: boolean
): BoundaryEdge | null {
  if (range.collapsed) {
    return null
  }
  const container = range.commonAncestorContainer
  if (container instanceof Text) {
    return edgeFromNode(container, range, caches, 'end', includeNonText, false)
  }
  if (
    range.endContainer instanceof Text &&
    range.endOffset > 0 &&
    enclosingClosedDetailsBody(range.endContainer, caches) === null
  ) {
    const direct = edgeFromNode(range.endContainer, range, caches, 'end', false, false)
    if (direct) {
      return direct
    }
  }
  const end = lastCandidateFromEnd(range, container)
  if (!end) {
    return null
  }
  let found: BoundaryEdge | null = null
  walkBackwardInRange(range, end.node, end.inspectFirst, caches, (node) => {
    const edge = edgeFromNode(node, range, caches, 'end', includeNonText, allowTrailingEmptyCell)
    if (edge) {
      found = edge
      return true
    }
    return false
  })
  return found
}

export function edgeFromNode(
  node: Node,
  range: Range,
  caches: StyleCaches,
  side: 'start' | 'end',
  includeNonText: boolean,
  allowEmptyCell: boolean
): BoundaryEdge | null {
  if (node instanceof Text) {
    const start = node === range.startContainer ? range.startOffset : 0
    const end = node === range.endContainer ? range.endOffset : node.length
    if (start >= end) {
      return null
    }
    const parent = node.parentElement
    if (
      !parent ||
      isClosedDetails(parent) ||
      !isSelectableElement(parent, caches) ||
      isHiddenLeaf(parent, caches)
    ) {
      return null
    }
    const slice = node.data.slice(start, end)
    let preservesNewlines: boolean | undefined
    if (isCollapsibleWhitespaceOnly(slice)) {
      preservesNewlines = elementPreservesNewlines(parent, caches)
      if (!preservesNewlines) {
        return null
      }
    }
    return {
      node,
      textOffset: side === 'start' ? start : end,
      element: parent,
      preservesNewlines,
      slice
    }
  }
  if (!includeNonText || !(node instanceof Element)) {
    return null
  }
  const tag = node.tagName.toUpperCase()
  const svgEdge =
    tag === 'SVG'
      ? node
      : node.namespaceURI === 'http://www.w3.org/2000/svg'
        ? node.closest('svg')
        : null
  if (tag === 'BR' || tag === 'IMG' || tag === 'HR' || svgEdge) {
    const target = svgEdge ?? node
    if (
      !target.parentNode ||
      !isSelectableElement(target, caches) ||
      isHiddenLeaf(target, caches)
    ) {
      return null
    }
    const isBr = tag === 'BR'
    return {
      node: target,
      textOffset: 0,
      element: target,
      preservesNewlines: isBr,
      slice: isBr ? '\n' : ''
    }
  }
  if (
    allowEmptyCell &&
    (node.tagName === 'TD' || node.tagName === 'TH') &&
    (side === 'end' ? node.previousElementSibling !== null : node.nextElementSibling !== null) &&
    isSelectableElement(node, caches) &&
    !isHiddenLeaf(node, caches) &&
    (side === 'end' ||
      (node.parentElement !== null &&
        rowHasNonBlankText(node.parentElement, caches) &&
        (node.textContent?.trim() ?? '') === ''))
  ) {
    return { node, textOffset: 0, element: node, preservesNewlines: false, slice: '' }
  }
  return null
}

function childIndexOf(node: Node): number {
  let index = 0
  for (let prev = node.previousSibling; prev; prev = prev.previousSibling) {
    index += 1
  }
  return index
}
