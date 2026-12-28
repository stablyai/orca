import { shadowTreeSelection } from '../native-chat/input/quotes/native-chat-quote-selection'
import { serializeCleanSelectionHtml } from './clean-selection-html'

export { serializeCleanSelectionHtml }

export type CleanSelectionCopyEvent = {
  defaultPrevented: boolean
  target?: EventTarget | null
  clipboardData: Pick<DataTransfer, 'setData'> | null
  preventDefault(): void
}

/**
 * Replaces Chromium's computed-style HTML serialization on native DOM copy with clean semantic
 * HTML (no theme `background-color`, `color`, or inline styles) so pasting into rich-text editors
 * never carries Orca's surface or theme colors.
 */
export function copyCleanSelection(event: CleanSelectionCopyEvent, doc?: Document): boolean {
  if (event.defaultPrevented || !event.clipboardData) {
    return false
  }
  const targetDoc =
    doc ??
    (event.target instanceof Node ? event.target.ownerDocument : null) ??
    (typeof document !== 'undefined' ? document : null)
  const selection = targetDoc?.getSelection() ?? null
  if (!targetDoc || !selection) {
    return false
  }
  if (
    isEditableTarget(event.target) ||
    isEditableNode(selection.anchorNode) ||
    isEditableNode(selection.focusNode)
  ) {
    return false
  }
  const shadow = shadowTreeSelection(selection)
  let range: Range
  if (shadow) {
    range = shadow.range
  } else {
    if (selection.isCollapsed || selection.rangeCount !== 1) {
      return false
    }
    range = selection.getRangeAt(0)
  }
  const rawText = selection.toString()
  if (!rawText) {
    return false
  }
  event.clipboardData.setData('text/plain', toNativePlainClipboardText(rawText, targetDoc))
  const cleanHtml = serializeCleanSelectionHtml(range)
  if (cleanHtml !== null) {
    event.clipboardData.setData('text/html', cleanHtml)
  }
  event.preventDefault()
  return true
}

function isEditableTarget(target: EventTarget | null | undefined): boolean {
  return target instanceof Node && isEditableNode(target)
}

function isEditableNode(node: Node | null): boolean {
  const element = node instanceof Element ? node : (node?.parentElement ?? null)
  if (!element) {
    return false
  }
  if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
    return true
  }
  const editableAncestor = element.closest('[contenteditable]')
  if (!editableAncestor) {
    return false
  }
  const value = editableAncestor.getAttribute('contenteditable')
  return (
    value === '' || value?.toLowerCase() === 'true' || value?.toLowerCase() === 'plaintext-only'
  )
}

function toNativePlainClipboardText(text: string, doc: Document): string {
  const normalized = text.replace(/\u00a0/g, ' ')
  const ua = doc.defaultView?.navigator?.userAgent ?? ''
  return ua.includes('Windows') ? normalized.replace(/\r?\n/g, '\r\n') : normalized
}
