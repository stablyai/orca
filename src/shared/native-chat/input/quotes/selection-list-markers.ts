/** Markdown list prefix for a selected `<li>`, including nesting indent. */
export function listItemMarker(li: Element): string {
  const indent = '  '.repeat(listNestingDepth(li))
  const parent = li.parentElement
  if (parent?.tagName === 'OL') {
    const start = Number(parent.getAttribute('start') || '1')
    let index = Number.isFinite(start) && start > 0 ? start : 1
    for (let sib = parent.firstElementChild; sib && sib !== li; sib = sib.nextElementSibling) {
      if (sib.tagName !== 'LI') {
        continue
      }
      const value = Number(sib.getAttribute('value') || '')
      index = Number.isFinite(value) && value > 0 ? value + 1 : index + 1
    }
    const own = Number(li.getAttribute('value') || '')
    if (Number.isFinite(own) && own > 0) {
      index = own
    }
    return `${indent}${index}. `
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
