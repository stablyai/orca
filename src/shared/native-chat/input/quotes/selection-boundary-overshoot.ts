import { trimZeroOverlapFormulaEndpoints } from '../../../markdown/markdown-math-selection'
import {
  elementPreservesNewlines,
  enclosingClosedDetailsBody,
  isAdjacentAfterNode,
  isAdjacentBeforeNode,
  stepLeadingLineBreaks,
  stepTrailingLineBreaks
} from './selection-dom-visibility'
import {
  createStyleCaches,
  edgeFromNode,
  findFirstEdge,
  findLastEdge,
  rangeTouchesRoot,
  resolveEdgeClampPoint,
  walkBackwardInRange,
  walkForwardInRange,
  type BoundaryEdge,
  type StyleCaches
} from './selection-edge-walker'

type OvershootPlan = {
  range: Range
  startNode: Node
  startOffset: number
  endNode: Node
  endOffset: number
  intended: string
}

/** Clamps a single-range overshoot selection for native copy; restores original endpoints and returns intended text if clamping dropped an authored break. */
export function clampSelectionForCopy(
  selection: Selection,
  root: Element,
  caches: StyleCaches = createStyleCaches(),
  skipFormulaTrim = false
): { clamped: boolean; fallbackText: string | null } {
  if (selection.isCollapsed || selection.rangeCount !== 1) {
    return { clamped: false, fallbackText: null }
  }
  const range = selection.getRangeAt(0)
  if (!rangeTouchesRoot(range, root)) {
    return { clamped: false, fallbackText: null }
  }
  // Check zero-overlap formula endpoints BEFORE the single-Text-node fast path so a range wholly
  // inside clipped `.katex-mathml` or `.vlist-s` returns empty without reversing endpoints.
  const formulaTrim = skipFormulaTrim ? null : trimZeroOverlapFormulaEndpoints(range)
  if (formulaTrim?.empty) {
    return { clamped: true, fallbackText: '' }
  }
  if (
    !formulaTrim &&
    (range.commonAncestorContainer instanceof Text ||
      hasExactTextEndpointsInRoot(range, root, caches))
  ) {
    return { clamped: false, fallbackText: null }
  }
  const original = {
    startNode: range.startContainer,
    startOffset: range.startOffset,
    endNode: range.endContainer,
    endOffset: range.endOffset
  }
  const backwards = isSelectionBackwards(selection, range)
  let active: Range | null = range
  if (formulaTrim) {
    applyRangeEndpoints(selection, range, formulaTrim, backwards)
    active = selection.rangeCount === 1 ? selection.getRangeAt(0) : null
    if (!active || active.collapsed) {
      return { clamped: true, fallbackText: null }
    }
  }
  const plan = planOvershootCleanup(active, root, selection.toString(), caches)
  if (!plan) {
    return { clamped: formulaTrim !== null, fallbackText: null }
  }
  applyRangeEndpoints(selection, active, plan, backwards)
  if (selection.toString() === plan.intended) {
    return { clamped: true, fallbackText: null }
  }
  // Clamping dropped an authored break (e.g. `<pre>code\n</pre>` or `<p>Code<br></p>`): restore the
  // original endpoints so repeated copies stay identical, and let the caller write `fallbackText`.
  applyRangeEndpoints(selection, active, original, backwards)
  return { clamped: true, fallbackText: plan.intended }
}

/** Strips spurious boundary newlines Chromium emits when a range overshoots onto select-none chrome or adjacent blocks. */
export function trimmedOvershootSelectionText(
  selection: Selection,
  root: Element,
  raw: string,
  caches: StyleCaches = createStyleCaches()
): string | null {
  if (selection.isCollapsed || selection.rangeCount !== 1) {
    return null
  }
  const range = selection.getRangeAt(0)
  if (range.commonAncestorContainer instanceof Text || !rangeTouchesRoot(range, root)) {
    return null
  }
  return planOvershootCleanup(range, root, raw, caches)?.intended ?? null
}

// Fast path: when both endpoints already sit on visible selectable Text inside `root`, overshoot cleanup is a no-op.
function hasExactTextEndpointsInRoot(range: Range, root: Element, caches: StyleCaches): boolean {
  const { startContainer, startOffset, endContainer, endOffset } = range
  if (
    !(startContainer instanceof Text) ||
    !(endContainer instanceof Text) ||
    startOffset >= startContainer.length ||
    endOffset <= 0 ||
    !root.contains(startContainer) ||
    !root.contains(endContainer)
  ) {
    return false
  }
  if (
    enclosingClosedDetailsBody(startContainer, caches) !== null ||
    enclosingClosedDetailsBody(endContainer, caches) !== null
  ) {
    return false
  }
  const first = edgeFromNode(startContainer, range, caches, 'start', false, false)
  if (!first || first.node !== startContainer || first.textOffset !== startOffset) {
    return false
  }
  const last = edgeFromNode(endContainer, range, caches, 'end', false, false)
  return last !== null && last.node === endContainer && last.textOffset === endOffset
}

function planOvershootCleanup(
  range: Range,
  root: Element,
  raw: string,
  caches: StyleCaches
): OvershootPlan | null {
  const leading = stepLeadingLineBreaks(raw, raw.length)
  const trailing = stepTrailingLineBreaks(raw, raw.length)
  if (leading.breaks === 0 && trailing.breaks === 0) {
    return null
  }
  const first = findFirstEdge(range, caches, true, true)
  if (!first || !root.contains(first.element)) {
    return null
  }
  const trailingTab = trailing.startIndex > 0 && raw.charCodeAt(trailing.startIndex - 1) === 9
  const last = findLastEdge(range, caches, true, trailingTab)
  if (!last || !root.contains(last.element)) {
    return null
  }
  const overshootsStart = leading.breaks > 0 && rangeStartsBeforeEdge(range, first)
  const overshootsEnd = trailing.breaks > 0 && rangeEndsAfterEdge(range, last)
  if (!overshootsStart && !overshootsEnd) {
    return null
  }
  let text = raw
  if (overshootsStart) {
    const kept = intentionalBoundaryLineBreaks(range, first, caches, 'start')
    if (leading.breaks > kept) {
      text = text.slice(stepLeadingLineBreaks(text, leading.breaks - kept).endIndex)
    }
  }
  if (overshootsEnd) {
    const currentTrailing = stepTrailingLineBreaks(text, text.length).breaks
    if (currentTrailing > 0) {
      const kept = intentionalBoundaryLineBreaks(range, last, caches, 'end')
      if (currentTrailing > kept) {
        text = text.slice(0, stepTrailingLineBreaks(text, currentTrailing - kept).startIndex)
      }
    }
  }
  if (text === raw) {
    return null
  }
  const startPoint = overshootsStart ? resolveEdgeClampPoint(first, 'start') : null
  const endPoint = overshootsEnd ? resolveEdgeClampPoint(last, 'end') : null
  return {
    range,
    startNode: startPoint?.node ?? range.startContainer,
    startOffset: startPoint?.offset ?? range.startOffset,
    endNode: endPoint?.node ?? range.endContainer,
    endOffset: endPoint?.offset ?? range.endOffset,
    intended: text
  }
}

function rangeStartsBeforeEdge(range: Range, first: BoundaryEdge): boolean {
  if (first.node instanceof Text) {
    return range.startContainer !== first.node || range.startOffset !== first.textOffset
  }
  if (first.node.tagName === 'TD' || first.node.tagName === 'TH') {
    return range.startContainer !== first.node || range.startOffset !== 0
  }
  if (
    first.node.tagName === 'BR' &&
    isAdjacentBeforeNode(range.startContainer, range.startOffset, first.node)
  ) {
    return false
  }
  return (
    range.startContainer !== first.node.parentNode ||
    range.startContainer.childNodes[range.startOffset] !== first.node
  )
}

function rangeEndsAfterEdge(range: Range, last: BoundaryEdge): boolean {
  if (last.node instanceof Text) {
    return range.endContainer !== last.node || range.endOffset !== last.textOffset
  }
  if (last.node.tagName === 'TD' || last.node.tagName === 'TH') {
    return range.endContainer !== last.node || range.endOffset !== 0
  }
  if (
    last.node.tagName === 'BR' &&
    isAdjacentAfterNode(range.endContainer, range.endOffset, last.node)
  ) {
    return false
  }
  return (
    range.endContainer !== last.node.parentNode ||
    range.endContainer.childNodes[range.endOffset - 1] !== last.node
  )
}

function isSelectionBackwards(selection: Selection, range: Range): boolean {
  return (
    selection.anchorNode === range.endContainer &&
    selection.anchorOffset === range.endOffset &&
    (selection.anchorNode !== range.startContainer || selection.anchorOffset !== range.startOffset)
  )
}

function applyRangeEndpoints(
  selection: Selection,
  range: Range,
  endpoints: { startNode: Node; startOffset: number; endNode: Node; endOffset: number },
  backwards: boolean
): void {
  const { startNode, startOffset, endNode, endOffset } = endpoints
  if (typeof selection.setBaseAndExtent === 'function') {
    const [aNode, aOff, fNode, fOff] = backwards
      ? [endNode, endOffset, startNode, startOffset]
      : [startNode, startOffset, endNode, endOffset]
    selection.setBaseAndExtent(aNode, aOff, fNode, fOff)
  } else if (
    backwards &&
    typeof selection.collapse === 'function' &&
    typeof selection.extend === 'function'
  ) {
    selection.collapse(endNode, endOffset)
    selection.extend(startNode, startOffset)
  } else {
    const clamped = range.cloneRange()
    clamped.setStart(startNode, startOffset)
    clamped.setEnd(endNode, endOffset)
    selection.removeAllRanges()
    selection.addRange(clamped)
  }
}

function intentionalBoundaryLineBreaks(
  range: Range,
  boundary: BoundaryEdge,
  caches: StyleCaches,
  side: 'start' | 'end'
): number {
  let count = 0
  const visit = (node: Node): boolean => {
    const edge =
      node === boundary.node ? boundary : edgeFromNode(node, range, caches, side, true, false)
    if (!edge) {
      return false
    }
    const added = countEdgeLineBreaks(edge, side, caches)
    if (added === null) {
      return true
    }
    count += added.breaks
    return added.stop
  }
  if (side === 'start') {
    walkForwardInRange(range, boundary.node, caches, visit)
  } else {
    walkBackwardInRange(range, boundary.node, true, caches, visit)
  }
  return count
}

function countEdgeLineBreaks(
  edge: BoundaryEdge,
  side: 'start' | 'end',
  caches: StyleCaches
): { breaks: number; stop: boolean } | null {
  if (edge.node instanceof Element) {
    return edge.node.tagName === 'BR' ? { breaks: 1, stop: false } : null
  }
  let breaks: number
  let stop: boolean
  if (side === 'start') {
    const scan = stepLeadingLineBreaks(edge.slice, edge.slice.length)
    breaks = scan.breaks
    stop = scan.endIndex < edge.slice.length
  } else {
    const scan = stepTrailingLineBreaks(edge.slice, edge.slice.length)
    breaks = scan.breaks
    stop = scan.startIndex > 0
  }
  if (breaks === 0) {
    return null
  }
  const preservesNewlines = edge.preservesNewlines ?? elementPreservesNewlines(edge.element, caches)
  return preservesNewlines ? { breaks, stop } : null
}
