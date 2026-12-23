import {
  markdownMathRangeText,
  markdownMathSelectionText,
  serializeVisibleRangeText,
  trimZeroOverlapFormulaEndpoints
} from '../../../markdown/markdown-math-selection'
import { matchSideChatCommand } from '../commands/native-chat-side-chat-quote-scan'
import {
  selectedTextEntersListItem,
  selectedTextTouchesCodeBlock,
  type SelectionTextOptions
} from '../../../markdown/selection-list-markers'
import {
  clampSelectionForCopy,
  trimmedOvershootSelectionText
} from './selection-boundary-overshoot'
import {
  boundedRangeInRoot,
  clampRangeTo,
  selectedTextEdges,
  selectionContentBelongsToRoot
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
/** Marks the phone's code text as code, for its chat page. */
export const NATIVE_CHAT_CODE_DATASET = { nativeChatCodeContent: '' } as const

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
  options: SelectionTextOptions = {}
): string {
  const range = selection.rangeCount > 0 ? selection.getRangeAt(0) : null
  const common = range?.commonAncestorContainer
  const commonElement = common instanceof Element ? common : (common?.parentElement ?? null)
  // Wholly inside one: a clone of the range wouldn't carry the marker to strip.
  if (commonElement?.closest(SECRET_SELECTOR)) {
    return ''
  }
  const secrets = range
    ? [...root.querySelectorAll(SECRET_SELECTOR)].filter((node) => range.intersectsNode(node))
    : []
  // The selection's own text has no list markers; CSS draws them.
  if (range && (options.listMarkers || options.codeFences || secrets.length > 0)) {
    const bounded = root.contains(range.commonAncestorContainer)
      ? range
      : (boundedRangeInRoot(range, root) ?? range)
    return serializeVisibleRangeText(bounded, root, options)
  }
  if (!range) {
    return selection.toString()
  }
  const math = readMathSelectionText(selection, root)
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
      : (boundedRangeInRoot(trimmed, root) ?? trimmed)
    return serializeVisibleRangeText(bounded, root)
  }
  const raw = selection.toString()
  return trimmedOvershootSelectionText(selection, root, raw) ?? raw
}

/** Handles `copy` in a transcript: extracts TeX for math, or clamps range overshoot so native copy keeps CRLF and HTML. */
export function copyNativeChatSelection(
  event: {
    defaultPrevented: boolean
    target?: EventTarget | null
    clipboardData: Pick<DataTransfer, 'setData'> | null
    preventDefault(): void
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
  const math = readMathSelectionText(selection, root)
  if (math !== null) {
    event.clipboardData.setData('text/plain', math)
    event.clipboardData.setData('text/html', '')
    event.preventDefault()
    return
  }
  const { clamped, fallbackText } = clampSelectionForCopy(selection, root)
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

/** `source` is the marked reply the selection sits in. */
export function readNativeChatQuotableSelection(
  root: HTMLElement
): { text: string; range: Range; source: Element } | null {
  const selection = window.getSelection()
  const shadow = selection ? shadowTreeSelection(selection) : null
  if (selection && shadow) {
    const source = root.contains(shadow.host) ? shadow.host.closest(QUOTE_SOURCE_SELECTOR) : null
    if (!source) {
      return null
    }
    const text = selection.toString().trim()
    return text ? { text, range: shadow.range, source } : null
  }
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) {
    return null
  }
  const range = selection.getRangeAt(0)
  if (!root.contains(range.startContainer)) {
    return null
  }
  const edges = selectedTextEdges(range)
  const source = edges?.first.parentElement?.closest(QUOTE_SOURCE_SELECTOR)
  if (!edges || !source || !root.contains(source)) {
    return null
  }
  if (!source.contains(edges.last)) {
    if (reachesAnotherReply(source, edges.last)) {
      return null
    }
  } else if (root.contains(range.commonAncestorContainer)) {
    const text = nativeChatSelectionText(selection, root, {
      listMarkers: selectedTextEntersListItem(edges),
      codeFences: selectedTextTouchesCodeBlock(edges)
    }).trim()
    return text === '' ? null : { text, range, source }
  }
  const clamped = clampRangeTo(range, source)
  const text = nativeChatRangeText(clamped, source)
  return text === '' ? null : { text, range: clamped, source }
}

/** The part of `range` inside `root` as a quote reads it, with list markers and code fences. */
export function nativeChatRangeText(range: Range, root: Element): string {
  const clamped = clampRangeTo(range, root)
  const edges = selectedTextEdges(clamped)
  return serializeVisibleRangeText(clamped, root, {
    listMarkers: selectedTextEntersListItem(edges),
    codeFences: selectedTextTouchesCodeBlock(edges)
  }).trim()
}

/** Clamping a selection that ends in or crosses another reply would drop reply text the user selected. */
function reachesAnotherReply(source: Element, lastSelected: Text): boolean {
  const replies = [...source.ownerDocument.querySelectorAll(QUOTE_SOURCE_SELECTOR)]
  const next = replies[replies.indexOf(source) + 1]
  return (
    next !== undefined &&
    (next.compareDocumentPosition(lastSelected) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  )
}

export function formatNativeChatQuote(text: string): string {
  // Every line break, so a Unicode paragraph separator cannot carry text out of the quote.
  const lines = text.trim().split(/\r\n|[\r\n\u2028\u2029]/)
  return `${lines.map((line) => (line.trim() ? `> ${line}` : '>')).join('\n')}\n\n`
}

/** The quote after what the draft holds, as typing it would: nothing is replaced or deduplicated. */
export function appendNativeChatQuote(draft: string, quote: string): string {
  return insertNativeChatQuote(draft, quote, draft.length).text
}

/** The quote at `caret` on lines of its own, and the caret right after it, as a paste leaves it. */
export function insertNativeChatQuote(
  draft: string,
  quote: string,
  caret: number
): { text: string; caret: number } {
  // Splitting a quoted line would unquote its tail, and a `/btw` below it would stop opening a side chat.
  const inQuotedLine = /(?:^|[\r\n\u2028\u2029]) {0,3}>.*$/.test(draft.slice(0, caret))
  // Nor may the quote split that `/btw`, or leave it indented: below a quote, 4 spaces stop it being a command.
  const command = matchSideChatCommand(draft)
  const atCommand = command && caret > command.quoteEnd && caret < command.tokenEnd
  const at = atCommand
    ? command.tokenStart
    : inQuotedLine
      ? caret + draft.slice(caret).search(/[\r\n\u2028\u2029]|$/)
      : caret
  const head = draft.slice(0, at)
  const before = head.trimEnd()
  const lead = before === '' ? '' : `${before}\n\n`
  // Indentation left of the caret belongs to the text after it; before the quote it would make a code block.
  const indent = atCommand
    ? ''
    : (/(?:^|[\r\n\u2028\u2029])([^\S\r\n\u2028\u2029]*)$/.exec(head)?.[1] ?? '')
  // The quote already ends with a blank line; line breaks right after the caret would double it.
  const after = (indent + draft.slice(at)).replace(/^\s*(?:\n|$)/, '')
  return { text: `${lead}${quote}${after}`, caret: lead.length + quote.length }
}

function readMathSelectionText(selection: Selection, root: Element): string | null {
  if (selection.isCollapsed || selection.rangeCount !== 1) {
    return null
  }
  const range = selection.getRangeAt(0)
  if (root.contains(range.commonAncestorContainer)) {
    return markdownMathSelectionText(selection, root)
  }
  const bounded = boundedRangeInRoot(range, root)
  return bounded ? markdownMathRangeText(bounded, root) : null
}

function toNativePlainClipboardText(text: string, doc: Document): string {
  const normalized = text.replace(/\u00a0/g, ' ')
  const ua = doc.defaultView?.navigator?.userAgent ?? ''
  return ua.includes('Windows') ? normalized.replace(/\r?\n/g, '\r\n') : normalized
}

function isTextControlTarget(target: EventTarget | null | undefined): boolean {
  return target instanceof Element && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
}
