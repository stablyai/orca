/** `listMarkers` writes back the `- ` / `N. ` markers CSS draws for list items, which selected text lacks. */
export type SelectionTextOptions = { listMarkers?: boolean }

export type ListMarkerState = {
  listMarkers: boolean
  /** Indent for a nested item's marker: the width of the markers it sits under. */
  listIndent: string
  /** The marker of the list item just entered, written before its first text. */
  pendingMarker: string
}

/** The Markdown marker CSS draws for a rendered list item: `- ` in a bullet list, `N. ` in a
 *  numbered one counted from its `start`; null for anything else. */
export function listItemMarker(item: Element): string | null {
  const list = item.tagName === 'LI' ? item.parentElement : null
  if (!list || (list.tagName !== 'UL' && list.tagName !== 'OL')) {
    return null
  }
  if (list.tagName === 'UL') {
    return '- '
  }
  const start = Number.parseInt(list.getAttribute('start') ?? '', 10)
  let number = Number.isFinite(start) ? start : 1
  for (
    let sibling = item.previousElementSibling;
    sibling;
    sibling = sibling.previousElementSibling
  ) {
    number += sibling.tagName === 'LI' ? 1 : 0
  }
  return `${number}. `
}

/** Enters `node` if it is a list item being marked: its marker waits for the item's first text,
 *  and nested items indent under it. Returns how to leave the item, or null. */
export function enterListItem(node: Element, state: ListMarkerState): (() => void) | null {
  const marker = state.listMarkers ? listItemMarker(node) : null
  if (!marker) {
    return null
  }
  const indent = state.listIndent
  state.pendingMarker = indent + marker
  state.listIndent = indent + ' '.repeat(marker.length)
  return () => {
    state.listIndent = indent
    state.pendingMarker = ''
  }
}

/** True when a range reaches into a list item, so its text needs the markers written back. */
export function rangeEntersListItem(range: Range): boolean {
  const ancestor = range.commonAncestorContainer
  const container = ancestor instanceof Element ? ancestor : ancestor.parentElement
  return [...(container?.querySelectorAll('li') ?? [])].some((item) => range.intersectsNode(item))
}
