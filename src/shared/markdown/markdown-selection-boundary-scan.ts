import {
  elementPreservesNewlines,
  firstDirectSummary,
  isClosedDetails,
  isCollapsibleWhitespaceOnly,
  isHiddenLeaf,
  isOwnSubtreeHidden,
  SELECTION_HIDDEN_SELECTOR,
  type StyleCaches
} from '../native-chat/input/quotes/selection-dom-visibility'

type BoundaryScan = 'found' | 'reached' | 'continue'

/** Scans visible content inside `node` before (`forward: true`) or after (`forward: false`) a boundary point. */
export function scanContentOutsideRange(
  node: Node,
  boundaryNode: Node | null,
  boundaryOffset: number,
  forward: boolean,
  skipLists: boolean,
  caches: StyleCaches
): BoundaryScan {
  if (boundaryNode && node === boundaryNode) {
    if (node instanceof Text) {
      const slice = forward ? node.data.slice(0, boundaryOffset) : node.data.slice(boundaryOffset)
      return hasVisibleText(node, slice, caches) ? 'found' : 'reached'
    }
    const start = forward ? 0 : boundaryOffset
    const end = forward ? Math.min(boundaryOffset, node.childNodes.length) : node.childNodes.length
    for (let i = start; i < end; i += 1) {
      if (
        scanContentOutsideRange(node.childNodes[i], null, 0, true, skipLists, caches) === 'found'
      ) {
        return 'found'
      }
    }
    return 'reached'
  }
  if (node instanceof Text) {
    return hasVisibleText(node, node.data, caches) ? 'found' : 'continue'
  }
  if (!(node instanceof Element)) {
    return 'continue'
  }
  if (skipLists && (node.tagName === 'UL' || node.tagName === 'OL')) {
    return boundaryNode && node.contains(boundaryNode) ? 'reached' : 'continue'
  }
  if (node.hasAttribute('data-math-source')) {
    return boundaryNode && node.contains(boundaryNode)
      ? 'reached'
      : isHiddenLeaf(node, caches)
        ? 'continue'
        : 'found'
  }
  if (node.matches(SELECTION_HIDDEN_SELECTOR) || isOwnSubtreeHidden(node, caches)) {
    return boundaryNode && node.contains(boundaryNode) ? 'reached' : 'continue'
  }
  if (isClosedDetails(node)) {
    const summary = firstDirectSummary(node, caches)
    if (summary) {
      const result = scanContentOutsideRange(
        summary,
        boundaryNode,
        boundaryOffset,
        forward,
        skipLists,
        caches
      )
      if (result !== 'continue') {
        return result
      }
    }
    return boundaryNode && node.contains(boundaryNode) ? 'reached' : 'continue'
  }
  for (
    let child = forward ? node.firstChild : node.lastChild;
    child;
    child = forward ? child.nextSibling : child.previousSibling
  ) {
    const result = scanContentOutsideRange(
      child,
      boundaryNode,
      boundaryOffset,
      forward,
      skipLists,
      caches
    )
    if (result !== 'continue') {
      return result
    }
  }
  return 'continue'
}

function hasVisibleText(node: Text, slice: string, caches: StyleCaches): boolean {
  if (!slice) {
    return false
  }
  const parent = node.parentElement
  if (parent && (isClosedDetails(parent) || isHiddenLeaf(parent, caches))) {
    return false
  }
  return parent && elementPreservesNewlines(parent, caches)
    ? true
    : !isCollapsibleWhitespaceOnly(slice)
}
