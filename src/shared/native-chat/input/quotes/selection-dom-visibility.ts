const NON_TEXT_CONTAINERS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'TEXTAREA',
  'SELECT',
  'OPTION',
  'IFRAME'
])

export type StyleCaches = {
  style: Map<Element, CSSStyleDeclaration | null>
  selectable: Map<Element, boolean>
  hiddenRoot: Map<Element, Element | null>
  detailsSummary: Map<Element, Element | null>
  closedDetailsBody: Map<Node, Element | null>
  rowHasText: Map<Element, boolean>
  preservesNewlines: Map<Element, boolean>
}

export function createStyleCaches(): StyleCaches {
  return {
    style: new Map(),
    selectable: new Map(),
    hiddenRoot: new Map(),
    detailsSummary: new Map(),
    closedDetailsBody: new Map(),
    rowHasText: new Map(),
    preservesNewlines: new Map()
  }
}

export function rowHasNonBlankText(row: Element, caches: StyleCaches): boolean {
  const cached = caches.rowHasText.get(row)
  if (cached !== undefined) {
    return cached
  }
  const hasText = (row.textContent?.trim() ?? '') !== ''
  caches.rowHasText.set(row, hasText)
  return hasText
}

export function isCollapsibleWhitespaceOnly(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i)
    if (ch !== 32 && ch !== 9 && ch !== 10 && ch !== 12 && ch !== 13) {
      return false
    }
  }
  return text.length > 0
}

// Why: CSS `user-select` is non-inherited, so `auto` resolves to the parent's used value (e.g. a timestamp <span> inside `select-none`).
export function isSelectableElement(element: Element, caches: StyleCaches): boolean {
  const cached = caches.selectable.get(element)
  if (cached !== undefined) {
    return cached
  }
  const style = computedStyle(element, caches)
  const userSelect = style?.userSelect || style?.getPropertyValue('-webkit-user-select') || ''
  const selectable =
    userSelect === 'none'
      ? false
      : userSelect === 'text' || userSelect === 'all' || userSelect === 'contain'
        ? true
        : element.parentElement === null || isSelectableElement(element.parentElement, caches)
  caches.selectable.set(element, selectable)
  return selectable
}

export function isHiddenLeaf(element: Element, caches: StyleCaches): boolean {
  const visibility = computedStyle(element, caches)?.visibility
  return (
    visibility === 'hidden' ||
    visibility === 'collapse' ||
    findHiddenSubtreeRoot(element, caches) !== null
  )
}

export function isClosedDetails(element: Element): boolean {
  return element.tagName === 'DETAILS' && !element.hasAttribute('open')
}

export function firstDirectSummary(details: Element, caches: StyleCaches): Element | null {
  const cached = caches.detailsSummary.get(details)
  if (cached !== undefined) {
    return cached
  }
  let found: Element | null = null
  for (let child = details.firstElementChild; child; child = child.nextElementSibling) {
    if (child.tagName === 'SUMMARY') {
      found = child
      break
    }
  }
  caches.detailsSummary.set(details, found)
  return found
}

/** Returns the closed `<details>` hiding `node` when `node` lies outside its first direct `<summary>`. */
export function enclosingClosedDetailsBody(node: Node, caches: StyleCaches): Element | null {
  const cached = caches.closedDetailsBody.get(node)
  if (cached !== undefined) {
    return cached
  }
  const parent = node.parentElement
  let result: Element | null
  if (!parent) {
    result = null
  } else if (isClosedDetails(parent) && node !== firstDirectSummary(parent, caches)) {
    result = parent
  } else {
    result = enclosingClosedDetailsBody(parent, caches)
  }
  caches.closedDetailsBody.set(node, result)
  return result
}

export function isOwnSubtreeHidden(element: Element, caches: StyleCaches): boolean {
  const parent = element.parentElement
  const hiddenByClosedDetails =
    parent !== null && isClosedDetails(parent) && element !== firstDirectSummary(parent, caches)
  return (
    element.hasAttribute('hidden') ||
    NON_TEXT_CONTAINERS.has(element.tagName) ||
    computedStyle(element, caches)?.display === 'none' ||
    hiddenByClosedDetails
  )
}

export function findHiddenSubtreeRoot(element: Element, caches: StyleCaches): Element | null {
  const cached = caches.hiddenRoot.get(element)
  if (cached !== undefined) {
    return cached
  }
  const parentRoot = element.parentElement
    ? findHiddenSubtreeRoot(element.parentElement, caches)
    : null
  const root = parentRoot ?? (isOwnSubtreeHidden(element, caches) ? element : null)
  caches.hiddenRoot.set(element, root)
  return root
}

export function elementPreservesNewlines(element: Element, caches: StyleCaches): boolean {
  const cached = caches.preservesNewlines.get(element)
  if (cached !== undefined) {
    return cached
  }
  const whiteSpace = computedStyle(element, caches)?.whiteSpace ?? ''
  const preserves = whiteSpace
    ? /^(pre|break-spaces)/.test(whiteSpace)
    : element.closest('pre') !== null
  caches.preservesNewlines.set(element, preserves)
  return preserves
}

function computedStyle(element: Element, caches: StyleCaches): CSSStyleDeclaration | null {
  const cached = caches.style.get(element)
  if (cached !== undefined) {
    return cached
  }
  const view = element.ownerDocument.defaultView ?? globalThis
  const style = typeof view.getComputedStyle === 'function' ? view.getComputedStyle(element) : null
  caches.style.set(element, style)
  return style
}

export function isAdjacentBeforeNode(container: Node, offset: number, target: Node): boolean {
  if (!(container instanceof Text) || offset !== container.length || !target.parentNode) {
    return false
  }
  let cur: Node | null = container
  while (cur && cur.parentNode !== target.parentNode && cur.nextSibling === null) {
    cur = cur.parentNode
  }
  return cur !== null && cur.nextSibling === target
}

export function isAdjacentAfterNode(container: Node, offset: number, target: Node): boolean {
  if (offset !== 0 || !target.parentNode) {
    return false
  }
  let cur: Node | null = container
  while (cur && cur.parentNode !== target.parentNode && cur.previousSibling === null) {
    cur = cur.parentNode
  }
  return cur !== null && target.nextSibling === cur
}

export function stepLeadingLineBreaks(
  text: string,
  maxBreaks: number
): { breaks: number; endIndex: number } {
  let i = 0
  let breaks = 0
  while (breaks < maxBreaks && i < text.length) {
    const ch = text.charCodeAt(i)
    if (ch !== 13 && ch !== 10) {
      break
    }
    i += ch === 13 && text.charCodeAt(i + 1) === 10 ? 2 : 1
    breaks += 1
  }
  return { breaks, endIndex: i }
}

export function stepTrailingLineBreaks(
  text: string,
  maxBreaks: number
): { breaks: number; startIndex: number } {
  let i = text.length
  let breaks = 0
  while (breaks < maxBreaks && i > 0) {
    const ch = text.charCodeAt(i - 1)
    if (ch !== 10 && ch !== 13) {
      break
    }
    i -= ch === 10 && i >= 2 && text.charCodeAt(i - 2) === 13 ? 2 : 1
    breaks += 1
  }
  return { breaks, startIndex: i }
}
