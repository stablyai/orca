import {
  enclosingClosedDetailsBody,
  findHiddenSubtreeRoot,
  firstDirectSummary,
  isOwnSubtreeHidden,
  type StyleCaches
} from './selection-dom-visibility'

type RangeStop = {
  stopBefore: Node | null
  stopAfter: Node | null
}

/** O(1)-per-step forward walk from `startNode` within `range` that skips closed disclosures and hidden subtrees. */
export function walkForwardInRange(
  range: Range,
  startNode: Node,
  caches: StyleCaches,
  visit: (node: Node) => boolean
): void {
  const container = range.commonAncestorContainer
  const stop = computeForwardStop(range, container)
  const walker = (container.ownerDocument ?? document).createTreeWalker(
    container,
    NodeFilter.SHOW_ALL
  )
  walker.currentNode = startNode
  for (let node: Node | null = startNode; node;) {
    if (node === stop.stopBefore) {
      break
    }
    const skip = skipForwardHidden(node, container, caches)
    if (skip !== undefined) {
      if (!skip || isPastForwardStop(skip, stop)) {
        break
      }
      walker.currentNode = skip
      node = skip
      continue
    }
    if (visit(node)) {
      return
    }
    if (node === stop.stopAfter) {
      break
    }
    node = walker.nextNode()
  }
}

/** O(1)-per-step backward walk from `startNode` within `range` that skips closed disclosures and hidden subtrees. */
export function walkBackwardInRange(
  range: Range,
  startNode: Node,
  inspectStart: boolean,
  caches: StyleCaches,
  visit: (node: Node) => boolean
): void {
  const container = range.commonAncestorContainer
  const stop = computeBackwardStop(range, container)
  const walker = (container.ownerDocument ?? document).createTreeWalker(
    container,
    NodeFilter.SHOW_ALL
  )
  walker.currentNode = startNode
  for (let node: Node | null = inspectStart ? startNode : walker.previousNode(); node;) {
    if (node === stop.stopBefore) {
      break
    }
    const skip = skipBackwardHidden(node, container, walker, caches)
    if (skip !== undefined) {
      if (!skip || isBeforeBackwardStop(skip, stop)) {
        break
      }
      node = skip
      continue
    }
    if (visit(node)) {
      return
    }
    if (node === stop.stopAfter) {
      break
    }
    node = walker.previousNode()
  }
}

export function firstCandidateFromStart(range: Range, container: Node): Node | null {
  const { startContainer, startOffset } = range
  if (startContainer instanceof CharacterData) {
    return startContainer
  }
  if (startContainer instanceof Element && startContainer.tagName === 'BR' && startOffset === 0) {
    return startContainer
  }
  if (startOffset < startContainer.childNodes.length) {
    return startContainer.childNodes[startOffset]
  }
  return nextNodeAfterSubtree(startContainer, container)
}

export function lastCandidateFromEnd(
  range: Range,
  container: Node
): { node: Node; inspectFirst: boolean } | null {
  const { endContainer, endOffset } = range
  if (endContainer instanceof CharacterData) {
    return { node: endContainer, inspectFirst: endOffset > 0 }
  }
  if (endOffset > 0) {
    const child = endContainer.childNodes[endOffset - 1]
    return child ? { node: deepestLastDescendant(child), inspectFirst: true } : null
  }
  return endContainer === container ? null : { node: endContainer, inspectFirst: false }
}

function skipForwardHidden(
  node: Node,
  container: Node,
  caches: StyleCaches
): Node | null | undefined {
  const closed = enclosingClosedDetailsBody(node, caches)
  if (closed && container.contains(closed)) {
    const summary = firstDirectSummary(closed, caches)
    if (
      summary &&
      (node.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    ) {
      return summary
    }
    return closed === container ? null : nextNodeAfterSubtree(closed, container)
  }
  if (node instanceof Element && isOwnSubtreeHidden(node, caches)) {
    return nextNodeAfterSubtree(node, container)
  }
  return undefined
}

function skipBackwardHidden(
  node: Node,
  container: Node,
  walker: TreeWalker,
  caches: StyleCaches
): Node | null | undefined {
  const closed = enclosingClosedDetailsBody(node, caches)
  if (closed && container.contains(closed)) {
    const summary = firstDirectSummary(closed, caches)
    if (
      summary &&
      (summary.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    ) {
      const target = deepestLastDescendant(summary)
      walker.currentNode = target
      return target
    }
    if (closed === container) {
      return null
    }
    walker.currentNode = closed
    return walker.previousNode()
  }
  const host = node instanceof Element ? node : node.parentElement
  const hiddenRoot = host ? findHiddenSubtreeRoot(host, caches) : null
  if (hiddenRoot && hiddenRoot !== container && container.contains(hiddenRoot)) {
    walker.currentNode = hiddenRoot
    return walker.previousNode()
  }
  return undefined
}

function computeForwardStop(range: Range, container: Node): RangeStop {
  const { endContainer, endOffset } = range
  if (endContainer instanceof CharacterData) {
    return endOffset === 0
      ? { stopBefore: endContainer, stopAfter: null }
      : { stopBefore: null, stopAfter: endContainer }
  }
  if (endOffset < endContainer.childNodes.length) {
    return { stopBefore: endContainer.childNodes[endOffset], stopAfter: null }
  }
  return { stopBefore: nextNodeAfterSubtree(endContainer, container), stopAfter: null }
}

function computeBackwardStop(range: Range, container: Node): RangeStop {
  const { startContainer, startOffset } = range
  if (startContainer instanceof CharacterData) {
    return startOffset >= startContainer.length
      ? { stopBefore: startContainer, stopAfter: null }
      : { stopBefore: null, stopAfter: startContainer }
  }
  return { stopBefore: null, stopAfter: firstCandidateFromStart(range, container) }
}

function isPastForwardStop(node: Node, stop: RangeStop): boolean {
  const boundary = stop.stopBefore ?? stop.stopAfter
  if (!boundary) {
    return false
  }
  return (
    node === stop.stopBefore ||
    (boundary.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  )
}

function isBeforeBackwardStop(node: Node, stop: RangeStop): boolean {
  const boundary = stop.stopBefore ?? stop.stopAfter
  if (!boundary) {
    return false
  }
  return (
    node === stop.stopBefore ||
    (boundary.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING) !== 0
  )
}

function nextNodeAfterSubtree(node: Node, container: Node): Node | null {
  for (let cur: Node | null = node; cur && cur !== container; cur = cur.parentNode) {
    if (cur.nextSibling) {
      return cur.nextSibling
    }
  }
  return null
}

function deepestLastDescendant(node: Node): Node {
  let cur = node
  while (cur.lastChild) {
    cur = cur.lastChild
  }
  return cur
}
