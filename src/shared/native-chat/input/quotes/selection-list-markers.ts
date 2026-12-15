function listNumber(element: Element, attribute: 'start' | 'value'): number | undefined {
  const raw = element.getAttribute(attribute)?.trim()
  if (!raw) {
    return undefined
  }
  const number = Number(raw)
  return Number.isInteger(number) ? number : undefined
}

/** Markdown list prefix for a selected `<li>`, including nesting indent. */
export function listItemMarker(li: Element): string {
  const indent = '  '.repeat(listNestingDepth(li))
  const parent = li.parentElement
  if (parent?.tagName === 'OL') {
    let index = listNumber(parent, 'start') ?? 1
    for (let sib = parent.firstElementChild; sib && sib !== li; sib = sib.nextElementSibling) {
      if (sib.tagName !== 'LI') {
        continue
      }
      index = (listNumber(sib, 'value') ?? index) + 1
    }
    return `${indent}${listNumber(li, 'value') ?? index}. `
  }
  return `${indent}- `
}

/** True when the range covers the start of this list item (so a marker should be emitted). */
export function selectionIncludesListItemStart(
  li: Element,
  range: Range,
  contained: boolean
): boolean {
  if (contained) {
    return true
  }
  if (!li.contains(range.startContainer) && range.startContainer !== li) {
    return true
  }
  if (range.startContainer === li) {
    return range.startOffset === 0
  }
  const before = li.ownerDocument.createRange()
  before.setStart(li, 0)
  before.setEnd(range.startContainer, range.startOffset)
  return before.toString().replace(/\s+/g, '').length === 0
}

function listNestingDepth(li: Element): number {
  let depth = 0
  for (let el = li.parentElement; el; el = el.parentElement) {
    if (el.tagName === 'UL' || el.tagName === 'OL') {
      depth += 1
    }
  }
  return Math.max(0, depth - 1)
}
