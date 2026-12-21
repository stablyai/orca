import {
  computedStyle,
  isCollapsibleWhitespaceOnly,
  type StyleCaches
} from '../native-chat/input/quotes/selection-dom-visibility'
import { findFirstEdge, findLastEdge } from '../native-chat/input/quotes/selection-edge-walker'
import { scanContentOutsideRange } from './markdown-selection-boundary-scan'
import {
  appendSelectionBufferText,
  createSelectionTextBuffer,
  type LinePrefixFrame
} from './markdown-selection-line-writer'

const LEAF_BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, pre, td, th, summary'

export type BlockMarkerContext = {
  range: Range
  root: Element
  caches: StyleCaches
  firstEdgeElement: Element | null
  lastEdgeElement: Element | null
  singleItemTarget: Element | null
  orderedNumbers: Map<Element, Map<Element, number>>
}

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

export function createBlockMarkerContext(
  range: Range,
  root: Element,
  caches: StyleCaches
): BlockMarkerContext {
  const first = findFirstEdge(range, caches, true, false)
  const last = findLastEdge(range, caches, true, false)
  const firstEdgeElement = first?.element ?? null
  const lastEdgeElement = last?.element ?? null
  return {
    range,
    root,
    caches,
    firstEdgeElement,
    lastEdgeElement,
    singleItemTarget: resolveSingleListItemOwnTarget(firstEdgeElement, lastEdgeElement, root),
    orderedNumbers: new Map()
  }
}

/** Collects active enclosing blockquote / list-item frames (outermost to innermost) above `container`. */
export function enclosingBlockMarkerFrames(
  container: Element,
  ctx: BlockMarkerContext
): LinePrefixFrame[] {
  const enclosingLi = resolveEnclosingListItem(container, ctx.root)
  const frames: LinePrefixFrame[] = []
  for (
    let cur: Element | null = container;
    cur && ctx.root.contains(cur);
    cur = cur.parentElement
  ) {
    if (cur === enclosingLi) {
      const liFrame = listItemMarkerFrame(cur, ctx)
      if (liFrame) {
        frames.push(liFrame)
      }
    } else if (cur.tagName === 'BLOCKQUOTE' && shouldMarkEnclosingBlockquote(cur, ctx)) {
      frames.push({ continuation: '> ' })
    }
  }
  return frames.toReversed()
}

export function elementBlockMarkerFrame(
  element: Element,
  ctx: BlockMarkerContext
): LinePrefixFrame | null {
  if (element.tagName === 'LI') {
    return listItemMarkerFrame(element, ctx)
  }
  return element.tagName === 'BLOCKQUOTE' ? { continuation: '> ' } : null
}

/** Applies eligible enclosing list/blockquote markers when a selection collapses onto one formula. */
export function applyFormulaBlockMarkers(
  formula: HTMLElement,
  source: string,
  range: Range,
  root: Element,
  caches: StyleCaches
): string {
  if (!source) {
    return source
  }
  const formulaRange = range.cloneRange()
  formulaRange.setStartBefore(formula)
  formulaRange.setEndAfter(formula)
  const ctx = createBlockMarkerContext(formulaRange, root, caches)
  const frames = enclosingBlockMarkerFrames(formula, ctx)
  if (!frames.length) {
    return source
  }
  const out = createSelectionTextBuffer(true)
  out.prefixStack.push(...frames)
  appendSelectionBufferText(out, source)
  return out.parts.join('')
}

function resolveSingleListItemOwnTarget(
  firstElement: Element | null,
  lastElement: Element | null,
  root: Element
): Element | null {
  if (!firstElement || !lastElement) {
    return null
  }
  const firstLi = closestInRoot(firstElement, 'li', root)
  const lastLi = closestInRoot(lastElement, 'li', root)
  if (!firstLi || firstLi !== lastLi) {
    return null
  }
  for (const nested of firstLi.querySelectorAll('li')) {
    if (
      (firstElement.compareDocumentPosition(nested) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 &&
      (lastElement.compareDocumentPosition(nested) & Node.DOCUMENT_POSITION_PRECEDING) !== 0
    ) {
      return null
    }
  }
  return firstLi
}

function shouldMarkEnclosingBlockquote(bq: Element, ctx: BlockMarkerContext): boolean {
  const { firstEdgeElement, lastEdgeElement, range, caches } = ctx
  if (!firstEdgeElement || !lastEdgeElement) {
    return false
  }
  const firstBlock = closestInRoot(firstEdgeElement, LEAF_BLOCK_SELECTOR, bq)
  const lastBlock = closestInRoot(lastEdgeElement, LEAF_BLOCK_SELECTOR, bq)
  if (!firstBlock || firstBlock !== lastBlock) {
    return true
  }
  const startsAtBqStart =
    !bq.contains(range.startContainer) ||
    scanContentOutsideRange(bq, range.startContainer, range.startOffset, true, false, caches) !==
      'found'
  const endsAtBqEnd =
    !bq.contains(range.endContainer) ||
    scanContentOutsideRange(bq, range.endContainer, range.endOffset, false, false, caches) !==
      'found'
  return startsAtBqStart && endsAtBqEnd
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

function listItemMarkerFrame(li: Element, ctx: BlockMarkerContext): LinePrefixFrame | null {
  const { range, caches, singleItemTarget } = ctx
  const checkbox = findDirectTaskCheckbox(li)
  const parent = li.parentElement
  const liListStyle = computedStyle(li, caches)?.listStyleType ?? ''
  if (
    !checkbox &&
    (liListStyle === 'none' ||
      (liListStyle === '' &&
        parent !== null &&
        (computedStyle(parent, caches)?.listStyleType ?? '') === 'none'))
  ) {
    return null
  }
  const baseMarker =
    parent?.tagName === 'OL' ? `${orderedListItemNumber(parent, li, ctx.orderedNumbers)}. ` : '- '
  const continuation = ' '.repeat(baseMarker.length)
  const startsAtStart =
    !li.contains(range.startContainer) ||
    scanContentOutsideRange(li, range.startContainer, range.startOffset, true, true, caches) !==
      'found'
  if (!startsAtStart) {
    // Mid-parent selection spanning nested items: keep child indentation without forging a bullet on line 1.
    const hasSelectedOwn =
      singleItemTarget !== li &&
      scanContentOutsideRange(li, range.startContainer, range.startOffset, false, true, caches) ===
        'found'
    return hasSelectedOwn ? { firstLine: '', continuation } : null
  }
  if (
    singleItemTarget === li &&
    li.contains(range.endContainer) &&
    scanContentOutsideRange(li, range.endContainer, range.endOffset, false, true, caches) ===
      'found'
  ) {
    return null
  }
  if (checkbox) {
    const checked = checkbox.checked || checkbox.hasAttribute('checked')
    return { firstLine: `${baseMarker}[${checked ? 'x' : ' '}] `, continuation }
  }
  return { firstLine: baseMarker, continuation }
}

function closestInRoot(element: Element, selector: string, root: Element): Element | null {
  const found = element.closest(selector)
  return found && root.contains(found) ? found : null
}

function orderedListItemNumber(
  ol: Element,
  targetLi: Element,
  cache: Map<Element, Map<Element, number>>
): number {
  let numbers = cache.get(ol)
  if (!numbers) {
    numbers = new Map()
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
      numbers.set(item, current)
      current += step
    }
    cache.set(ol, numbers)
  }
  return numbers.get(targetLi) ?? 1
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
