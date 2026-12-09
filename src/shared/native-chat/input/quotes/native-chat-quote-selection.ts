import { hasIntersectingSelector } from '../../../markdown/markdown-math-overlap'
import {
  markdownMathRangeText,
  markdownMathSelectionText,
  serializeVisibleRangeText,
  trimZeroOverlapFormulaEndpoints,
  wasCopyEventMathChecked
} from '../../../markdown/markdown-math-selection'
import {
  clampSelectionForCopy,
  trimmedOvershootSelectionText
} from './selection-boundary-overshoot'
import {
  boundedRangeInRoot,
  createStyleCaches,
  rangeTouchesRoot,
  selectedTextEdges,
  selectionContentBelongsToRoot,
  type StyleCaches
} from './selection-edge-walker'

const copyClampSnapshots = new WeakMap<
  Document,
  {
    startContainer: WeakRef<Node>
    startOffset: number
    endContainer: WeakRef<Node>
    endOffset: number
  }
>()
const suppressedCopyClampEvents = new WeakSet<Event>()

/** True while a `selectionchange` event is the direct result of our copy-time clamp (so copy-on-select ignores it across split panes). */
export function isSelectionChangeFromCopyClamp(doc: Document, event?: Event): boolean {
  if (event && suppressedCopyClampEvents.has(event)) {
    return true
  }
  const snapshot = copyClampSnapshots.get(doc)
  if (!snapshot) {
    return false
  }
  const selection = doc.getSelection()
  const range = selection && selection.rangeCount === 1 ? selection.getRangeAt(0) : null
  if (
    !range ||
    range.startContainer !== snapshot.startContainer.deref() ||
    range.startOffset !== snapshot.startOffset ||
    range.endContainer !== snapshot.endContainer.deref() ||
    range.endOffset !== snapshot.endOffset
  ) {
    copyClampSnapshots.delete(doc)
    return false
  }
  copyClampSnapshots.delete(doc)
  if (event) {
    suppressedCopyClampEvents.add(event)
  }
  return true
}

export { selectedTextEdges, selectionContentBelongsToRoot }

/** Only agent-reply prose marked with this attribute may be quoted, in desktop and phone chat. */
export const NATIVE_CHAT_QUOTE_SOURCE_PROPS = { 'data-native-chat-quote-source': '' } as const
/** The same attribute as react-native-web's `dataSet`, for the phone's chat page. */
export const NATIVE_CHAT_QUOTE_SOURCE_DATASET = { nativeChatQuoteSource: '' } as const

const QUOTE_SOURCE_SELECTOR = '[data-native-chat-quote-source]'

/**
 * Marks controls that can show a secret (the webhook card's revealed key). Their text never enters a
 * quote, copy-on-select, the context menu's copy or transcript find; their own Copy buttons stay.
 */
export const NATIVE_CHAT_SECRET_PROPS = {
  'data-native-chat-secret': '',
  'data-native-chat-find-skip': ''
} as const
const SECRET_SELECTOR = '[data-native-chat-secret]'

/** The selection's text as the transcript reads it, with any secret-bearing control left out. */
export function nativeChatSelectionText(
  selection: Selection,
  root: Element,
  caches: StyleCaches = createStyleCaches()
): string {
  const range = selection.rangeCount > 0 ? selection.getRangeAt(0) : null
  const common = range?.commonAncestorContainer
  const commonElement = common instanceof Element ? common : (common?.parentElement ?? null)
  // Wholly inside one: a clone of the range wouldn't carry the marker to strip.
  if (commonElement?.closest(SECRET_SELECTOR)) {
    return ''
  }
  if (
    range &&
    !range.collapsed &&
    !(common instanceof Text) &&
    (commonElement && root.contains(commonElement)
      ? hasIntersectingSelector(commonElement, range, SECRET_SELECTOR)
      : rangeTouchesRoot(range, root) && hasIntersectingSelector(root, range, SECRET_SELECTOR))
  ) {
    const bounded = root.contains(range.commonAncestorContainer)
      ? range
      : (boundedRangeInRoot(range, root, caches) ?? range)
    return serializeVisibleRangeText(bounded, root, caches)
  }
  if (!range) {
    return selection.toString()
  }
  const math = readMathSelectionText(selection, root, caches)
  if (math !== null) {
    return math
  }
  const formulaTrim = trimZeroOverlapFormulaEndpoints(range)
  if (formulaTrim) {
    if (formulaTrim.empty) {
      return ''
    }
    const trimmed = range.cloneRange()
    trimmed.setStart(formulaTrim.startNode, formulaTrim.startOffset)
    trimmed.setEnd(formulaTrim.endNode, formulaTrim.endOffset)
    const bounded = root.contains(trimmed.commonAncestorContainer)
      ? trimmed
      : (boundedRangeInRoot(trimmed, root, caches) ?? trimmed)
    return serializeVisibleRangeText(bounded, root, caches)
  }
  const raw = selection.toString()
  return trimmedOvershootSelectionText(selection, root, raw, caches) ?? raw
}

/** Handles `copy` in a transcript: extracts TeX for math, or clamps range overshoot so native copy keeps CRLF and HTML. */
export function copyNativeChatSelection(
  event: {
    defaultPrevented: boolean
    target?: EventTarget | null
    clipboardData: Pick<DataTransfer, 'setData'> | null
    preventDefault(): void
    nativeEvent?: Event
  },
  root: Element
): void {
  if (event.defaultPrevented || !event.clipboardData || isTextControlTarget(event.target)) {
    return
  }
  const selection = root.ownerDocument.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) {
    return
  }
  const caches = createStyleCaches()
  const range = selection.getRangeAt(0)
  const mathChecked = wasCopyEventMathChecked(event, range)
  if (!mathChecked) {
    const math = readMathSelectionText(selection, root, caches)
    if (math !== null) {
      event.clipboardData.setData('text/plain', math)
      event.clipboardData.setData('text/html', '')
      event.preventDefault()
      return
    }
  }
  const { clamped, fallbackText } = clampSelectionForCopy(selection, root, caches, mathChecked)
  if (!clamped) {
    return
  }
  const activeRange = selection.rangeCount === 1 ? selection.getRangeAt(0) : null
  if (activeRange) {
    copyClampSnapshots.set(root.ownerDocument, {
      startContainer: new WeakRef(activeRange.startContainer),
      startOffset: activeRange.startOffset,
      endContainer: new WeakRef(activeRange.endContainer),
      endOffset: activeRange.endOffset
    })
  }
  if (fallbackText !== null) {
    event.clipboardData.setData(
      'text/plain',
      toNativePlainClipboardText(fallbackText, root.ownerDocument)
    )
    // Never write raw `cloneContents()` HTML: it would include unselected/secret DOM nodes inside the range.
    event.clipboardData.setData('text/html', '')
    event.preventDefault()
  }
}

/** Lightweight presence check for non-collapsed selections in `root` without serializing text or scanning secrets/math. */
export function hasNativeChatSelectionInRoot(
  root: ParentNode,
  selection: Selection | null = typeof window !== 'undefined' ? window.getSelection() : null
): boolean {
  if (!selection) {
    return false
  }
  const shadow = shadowTreeSelection(selection)
  if (shadow) {
    return root instanceof Node && root.contains(shadow.host)
  }
  if (selection.isCollapsed || selection.rangeCount !== 1) {
    return false
  }
  if (root instanceof Element) {
    return selectionContentBelongsToRoot(selection, root)
  }
  const range = selection.getRangeAt(0)
  return (
    root instanceof Node && root.contains(range.startContainer) && root.contains(range.endContainer)
  )
}

/**
 * A selection inside an open shadow root (a desktop diff card's rows) shows on the document as
 * collapsed at its host. Its real range lives in the shadow tree; null for any other selection.
 */
export function shadowTreeSelection(selection: Selection): { host: Element; range: Range } | null {
  // Cheap checks first: this runs on every caret move, and most selections have no shadow host.
  if (!selection.isCollapsed || selection.rangeCount !== 1) {
    return null
  }
  const anchor = selection.anchorNode
  const host =
    anchor instanceof Element && anchor.shadowRoot
      ? anchor
      : anchor?.childNodes[selection.anchorOffset]
  const shadowRoot = host instanceof Element ? host.shadowRoot : null
  if (
    !(host instanceof Element) ||
    !shadowRoot ||
    typeof selection.getComposedRanges !== 'function'
  ) {
    return null
  }
  const [composed] = selection.getComposedRanges({ shadowRoots: [shadowRoot] })
  // A selection running out of the card into the transcript has no range inside it alone.
  if (
    !composed ||
    composed.collapsed ||
    composed.startContainer.getRootNode() !== shadowRoot ||
    composed.endContainer.getRootNode() !== shadowRoot
  ) {
    return null
  }
  const range = host.ownerDocument.createRange()
  range.setStart(composed.startContainer, composed.startOffset)
  range.setEnd(composed.endContainer, composed.endOffset)
  return { host, range }
}

export function readNativeChatQuotableSelection(
  root: HTMLElement
): { text: string; rawText: string; range: Range } | null {
  const selection = window.getSelection()
  const shadow = selection ? shadowTreeSelection(selection) : null
  if (selection && shadow) {
    if (!root.contains(shadow.host) || !shadow.host.closest(QUOTE_SOURCE_SELECTOR)) {
      return null
    }
    const rawText = selection.toString()
    const text = rawText.trim()
    return text === '' ? null : { text, rawText, range: shadow.range }
  }
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) {
    return null
  }
  const range = selection.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) {
    return null
  }
  const caches = createStyleCaches()
  const edges = selectedTextEdges(range, caches)
  const source = edges?.first.parentElement?.closest(QUOTE_SOURCE_SELECTOR)
  if (!edges || !source || !source.contains(edges.last)) {
    return null
  }
  const rawText = nativeChatSelectionText(selection, root, caches)
  const text = rawText.trim()
  return text === '' ? null : { text, rawText, range }
}

export function formatNativeChatQuote(text: string): string {
  // Every line break, so a Unicode paragraph separator cannot carry text out of the quote.
  const lines = text.trim().split(/\r\n|[\r\n\u2028\u2029]/)
  return `${lines.map((line) => (line.trim() ? `> ${line}` : '>')).join('\n')}\n\n`
}

/** The quote after what the draft holds, as typing it would: nothing is replaced or deduplicated. */
export function appendNativeChatQuote(draft: string, quote: string): string {
  const kept = draft.trimEnd()
  return kept === '' ? quote : `${kept}\n\n${quote}`
}

function readMathSelectionText(
  selection: Selection,
  root: Element,
  caches: StyleCaches = createStyleCaches()
): string | null {
  if (selection.isCollapsed || selection.rangeCount !== 1) {
    return null
  }
  const range = selection.getRangeAt(0)
  if (root.contains(range.commonAncestorContainer)) {
    return markdownMathSelectionText(selection, root, caches)
  }
  const bounded = boundedRangeInRoot(range, root, caches)
  return bounded ? markdownMathRangeText(bounded, root, caches) : null
}

function toNativePlainClipboardText(text: string, doc: Document): string {
  const normalized = text.replace(/\u00a0/g, ' ')
  const ua = doc.defaultView?.navigator?.userAgent ?? ''
  return ua.includes('Windows') ? normalized.replace(/\r?\n/g, '\r\n') : normalized
}

function isTextControlTarget(target: EventTarget | null | undefined): boolean {
  return target instanceof Element && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
}
