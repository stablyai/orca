/**
 * `listMarkers` writes back the `- ` / `N. ` markers CSS draws for list items, which selected text lacks.
 * `codeFences` wraps the text of each code block in a fence.
 */
export type SelectionTextOptions = { listMarkers?: boolean; codeFences?: boolean }

type SelectedTextEdges = { first: Text; last: Text } | null

/** The phone's code blocks have no `<pre>`, so they carry the attribute. */
export const CODE_BLOCK_SELECTOR = 'pre, [data-native-chat-code-content]'

/** The phone's list items have no `<li>`, so they carry their own marker. */
const LIST_MARKER_ATTRIBUTE = 'data-native-chat-list-marker'

/** That attribute as react-native-web's `dataSet`. */
export function phoneListMarkerProps(marker: string): {
  dataSet: { nativeChatListMarker: string }
} {
  return { dataSet: { nativeChatListMarker: marker } }
}

export type ListMarkerState = {
  listMarkers: boolean
  /** Indent for every later line of the open item: the width of the markers it sits under. */
  listIndent: string
  /** The markers of the list items entered since the last text, written before the next. */
  pendingMarker: string
  itemNumbers: Map<Element, number>
}

export function createListMarkerState({
  listMarkers = false
}: SelectionTextOptions): ListMarkerState {
  return { listMarkers, listIndent: '', pendingMarker: '', itemNumbers: new Map() }
}

/** The Markdown marker CSS draws for a rendered list item; null for anything else. */
function listItemMarker(item: Element, itemNumbers: Map<Element, number>): string | null {
  const own = item.getAttribute(LIST_MARKER_ATTRIBUTE)
  if (own !== null) {
    return own
  }
  const list = item.tagName === 'LI' ? item.parentElement : null
  if (list?.tagName === 'UL') {
    return '- '
  }
  if (list?.tagName !== 'OL') {
    return null
  }
  const number = listItemNumber(item, list, itemNumbers)
  itemNumbers.set(item, number)
  return `${number}. `
}

/** Counts on from the nearest item whose number is known (`li[value]`, or already walked), else the list's `start`. */
function listItemNumber(item: Element, list: Element, itemNumbers: Map<Element, number>): number {
  let steps = 0
  for (let earlier: Element | null = item; earlier; earlier = earlier.previousElementSibling) {
    if (earlier.tagName !== 'LI') {
      continue
    }
    const known = itemNumbers.get(earlier) ?? integerAttribute(earlier, 'value')
    if (known !== null) {
      return known + steps
    }
    steps += 1
  }
  return (integerAttribute(list, 'start') ?? 1) + steps - 1
}

function integerAttribute(element: Element, name: string): number | null {
  const value = Number.parseInt(element.getAttribute(name) ?? '', 10)
  return Number.isFinite(value) ? value : null
}

/** Enters `node` if it is a list item being marked. Returns how to leave the item, or null. */
export function enterListItem(node: Element, state: ListMarkerState): (() => void) | null {
  const marker = state.listMarkers ? listItemMarker(node, state.itemNumbers) : null
  if (!marker) {
    return null
  }
  const { listIndent, pendingMarker } = state
  state.pendingMarker = (pendingMarker || listIndent) + marker
  state.listIndent = listIndent + ' '.repeat(marker.length)
  return () => {
    state.listIndent = listIndent
    // An item that wrote no text leaves its parents' markers still to be written.
    state.pendingMarker &&= pendingMarker
  }
}

/** `value` with the markers waiting for it, or indented under the open item when it starts a later line. */
export function takeListItemText(
  value: string,
  startsLine: boolean,
  state: ListMarkerState
): string {
  const { listIndent, pendingMarker } = state
  if (!listIndent) {
    return value
  }
  state.pendingMarker = ''
  const linePrefix = startsLine && !value.startsWith('\n') ? listIndent : ''
  return (pendingMarker || linePrefix) + value.replace(/\n(?=[^\n])/g, `\n${listIndent}`)
}

/** True when selected text reaches into a list item from outside it, so it needs the markers written back. */
export function selectedTextEntersListItem(edges: SelectedTextEdges): boolean {
  return selectedTextEnters(edges, `li, [${LIST_MARKER_ATTRIBUTE}]`)
}

export function selectedTextTouchesCodeBlock(edges: SelectedTextEdges): boolean {
  return (
    Boolean(edges?.first.parentElement?.closest(CODE_BLOCK_SELECTOR)) ||
    selectedTextEnters(edges, CODE_BLOCK_SELECTOR)
  )
}

function selectedTextEnters(edges: SelectedTextEdges, selector: string): boolean {
  if (!edges) {
    return false
  }
  const range = edges.first.ownerDocument.createRange()
  range.setStart(edges.first, 0)
  range.setEnd(edges.last, edges.last.length)
  const ancestor = range.commonAncestorContainer
  return (
    ancestor instanceof Element &&
    [...ancestor.querySelectorAll(selector)].some((item) => range.intersectsNode(item))
  )
}
