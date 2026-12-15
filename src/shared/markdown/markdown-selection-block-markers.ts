import {
  elementPreservesNewlines,
  firstDirectSummary,
  isClosedDetails,
  isCollapsibleWhitespaceOnly,
  isHiddenLeaf,
  isOwnSubtreeHidden,
  type StyleCaches
} from '../native-chat/input/quotes/selection-dom-visibility'
import { findFirstEdge, findLastEdge } from '../native-chat/input/quotes/selection-edge-walker'
import type { LinePrefixFrame } from './markdown-selection-line-writer'

const SKIPPED_SELECTOR =
  '.select-none, .sr-only, [aria-hidden="true"], [hidden], [data-native-chat-secret], button, input, textarea, script, style, svg'

/** True when `range` lies inside or intersects any `<li>` or `<blockquote>` within `root`. */
export function rangeTouchesBlockMarkers(range: Range, root: Element): boolean {
  const common = range.commonAncestorContainer
  const commonEl = common instanceof Element ? common : common.parentElement
  if (!commonEl || !root.contains(commonEl)) {
    return false
  }
  const ancestor = commonEl.closest('li, blockquote')
  if (ancestor && root.contains(ancestor)) {
    return true
  }
  for (const candidate of commonEl.querySelectorAll('li, blockquote')) {
    if (range.intersectsNode(candidate)) {
      return true
    }
  }
  return false
}

/** Returns the prefix frame for an enclosing `<li>` when `container` lies inside its own content. */
export function enclosingListItemFrame(
  container: Element,
  range: Range,
  root: Element,
  singleItemTarget: Element | null,
  caches: StyleCaches
): LinePrefixFrame | null {
  const li = resolveEnclosingListItem(container, root)
  return li ? listItemMarkerFrame(li, range, singleItemTarget, caches) : null
}

/** Returns the prefix frame for a visited `<li>` or `<blockquote>`, or null. */
export function elementBlockMarkerFrame(
  element: Element,
  range: Range,
  singleItemTarget: Element | null,
  caches: StyleCaches
): LinePrefixFrame | null {
  if (element.tagName === 'LI') {
    return listItemMarkerFrame(element, range, singleItemTarget, caches)
  }
  return element.tagName === 'BLOCKQUOTE' ? { continuation: '> ' } : null
}

/** Returns the single `<li>` when all visible selected content lies exclusively within that item's own content. */
export function findSingleListItemOwnTarget(
  range: Range,
  root: Element,
  caches: StyleCaches
): Element | null {
  const first = findFirstEdge(range, caches, true, false)
  const last = findLastEdge(range, caches, true, false)
  if (!first || !last) {
    return null
  }
  const firstLi = closestListItemInRoot(first.element, root)
  const lastLi = closestListItemInRoot(last.element, root)
  if (!firstLi || firstLi !== lastLi) {
    return null
  }
  for (const nested of firstLi.querySelectorAll('li')) {
    if (
      (first.element.compareDocumentPosition(nested) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 &&
      (last.element.compareDocumentPosition(nested) & Node.DOCUMENT_POSITION_PRECEDING) !== 0
    ) {
      return null
    }
  }
  return firstLi
}

/** Prepends the list marker when a single formula is the entire own content of its `<li>`. */
export function prependFormulaListMarker(
  formula: HTMLElement,
  source: string,
  range: Range,
  root: Element,
  caches: StyleCaches
): string {
  const enclosingLi = resolveEnclosingListItem(formula, root)
  if (!enclosingLi) {
    return source
  }
  const formulaRange = range.cloneRange()
  formulaRange.setStartBefore(formula)
  formulaRange.setEndAfter(formula)
  const frame = listItemMarkerFrame(enclosingLi, formulaRange, enclosingLi, caches)
  return frame?.firstLine ? `${frame.firstLine}${source}` : source
}

function resolveEnclosingListItem(container: Element, root: Element): Element | null {
  for (let cur: Element | null = container; cur && root.contains(cur); cur = cur.parentElement) {
    if (cur.tagName === 'UL' || cur.tagName === 'OL') {
      return null
    }
    if (cur.tagName === 'LI') {
      return cur
    }
  }
  return null
}

function listItemMarkerFrame(
  li: Element,
  range: Range,
  singleItemTarget: Element | null,
  caches: StyleCaches
): LinePrefixFrame | null {
  if (
    li.contains(range.startContainer) &&
    scanOwnContentOutsideRange(li, range.startContainer, range.startOffset, true, caches) ===
      'found'
  ) {
    return null
  }
  if (
    singleItemTarget === li &&
    li.contains(range.endContainer) &&
    scanOwnContentOutsideRange(li, range.endContainer, range.endOffset, false, caches) === 'found'
  ) {
    return null
  }
  const checkbox = findDirectTaskCheckbox(li)
  const parent = li.parentElement
  const liListStyle = computedListStyleType(li, caches)
  if (
    !checkbox &&
    (liListStyle === 'none' ||
      (liListStyle === '' && parent !== null && computedListStyleType(parent, caches) === 'none'))
  ) {
    return null
  }
  const baseMarker = parent?.tagName === 'OL' ? `${orderedListItemNumber(parent, li)}. ` : '- '
  const continuation = ' '.repeat(baseMarker.length)
  if (checkbox) {
    const checked = checkbox.checked || checkbox.hasAttribute('checked')
    return { firstLine: `${baseMarker}[${checked ? 'x' : ' '}] `, continuation }
  }
  return { firstLine: baseMarker, continuation }
}

function closestListItemInRoot(element: Element, root: Element): Element | null {
  const li = element.closest('li')
  return li && root.contains(li) ? li : null
}

function orderedListItemNumber(ol: Element, targetLi: Element): number {
  const items: Element[] = []
  for (let child = ol.firstElementChild; child; child = child.nextElementSibling) {
    if (child.tagName === 'LI') {
      items.push(child)
    }
  }
  const reversed = ol.hasAttribute('reversed')
  let current = parseHtmlInteger(ol.getAttribute('start')) ?? (reversed ? items.length : 1)
  const step = reversed ? -1 : 1
  for (const item of items) {
    const parsedValue = parseHtmlInteger(item.getAttribute('value'))
    if (parsedValue !== null) {
      current = parsedValue
    }
    if (item === targetLi) {
      return current
    }
    current += step
  }
  return 1
}

function parseHtmlInteger(raw: string | null): number | null {
  if (raw === null) {
    return null
  }
  const parsed = Number.parseInt(raw.trim(), 10)
  return Number.isNaN(parsed) ? null : parsed
}

function findDirectTaskCheckbox(li: Element): HTMLInputElement | null {
  const first = firstNonWhitespaceChild(li)
  if (!first) {
    return null
  }
  if (isTaskCheckboxElement(first)) {
    return first
  }
  if (first.tagName === 'P') {
    const inParagraph = firstNonWhitespaceChild(first)
    return inParagraph && isTaskCheckboxElement(inParagraph) ? inParagraph : null
  }
  return null
}

function firstNonWhitespaceChild(parent: Element): Element | null {
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (child instanceof Text) {
      if (child.data.length > 0 && !isCollapsibleWhitespaceOnly(child.data)) {
        return null
      }
      continue
    }
    if (child instanceof Element) {
      return child
    }
  }
  return null
}

function isTaskCheckboxElement(element: Element): element is HTMLInputElement {
  return (
    element.tagName === 'INPUT' && (element.getAttribute('type') ?? '').toLowerCase() === 'checkbox'
  )
}

function computedListStyleType(element: Element, caches: StyleCaches): string {
  const cached = caches.style.get(element)
  if (cached !== undefined) {
    return cached?.listStyleType ?? ''
  }
  const view = element.ownerDocument.defaultView ?? globalThis
  const style = typeof view.getComputedStyle === 'function' ? view.getComputedStyle(element) : null
  caches.style.set(element, style)
  return style?.listStyleType ?? ''
}

type BoundaryScan = 'found' | 'reached' | 'continue'

function scanOwnContentOutsideRange(
  node: Node,
  boundaryNode: Node | null,
  boundaryOffset: number,
  forward: boolean,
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
      if (scanOwnContentOutsideRange(node.childNodes[i], null, 0, true, caches) === 'found') {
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
  if (node.tagName === 'UL' || node.tagName === 'OL') {
    return boundaryNode && node.contains(boundaryNode) ? 'reached' : 'continue'
  }
  if (node.hasAttribute('data-math-source')) {
    return boundaryNode && node.contains(boundaryNode)
      ? 'reached'
      : isHiddenLeaf(node, caches)
        ? 'continue'
        : 'found'
  }
  if (node.matches(SKIPPED_SELECTOR) || isOwnSubtreeHidden(node, caches)) {
    return boundaryNode && node.contains(boundaryNode) ? 'reached' : 'continue'
  }
  if (isClosedDetails(node)) {
    const summary = firstDirectSummary(node, caches)
    if (summary) {
      const result = scanOwnContentOutsideRange(
        summary,
        boundaryNode,
        boundaryOffset,
        forward,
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
    const result = scanOwnContentOutsideRange(child, boundaryNode, boundaryOffset, forward, caches)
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
