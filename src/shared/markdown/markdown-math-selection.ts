import {
  createStyleCaches,
  elementPreservesNewlines,
  firstDirectSummary,
  isClosedDetails,
  isHiddenLeaf,
  isOwnSubtreeHidden,
  SELECTION_HIDDEN_SELECTOR,
  type StyleCaches
} from '../native-chat/input/quotes/selection-dom-visibility'
import {
  boundaryChild,
  collectSelectedFormulas,
  formulaHasVisibleOverlap,
  trimZeroOverlapFormulaEndpoints
} from './markdown-math-overlap'
import {
  createBlockMarkerContext,
  elementBlockMarkerFrame,
  enclosingBlockMarkerFrames,
  prependFormulaListMarker,
  type BlockMarkerContext
} from './markdown-selection-block-markers'
import {
  appendSelectionBufferText,
  blockEnterLineBreaks,
  blockExitLineBreaks,
  createSelectionTextBuffer,
  popSelectionPrefixFrame,
  type SelectionTextBuffer
} from './markdown-selection-line-writer'

export { trimZeroOverlapFormulaEndpoints }

/** A selection's text with each `[data-math-source]` formula as its TeX, not KaTeX's duplicated
 *  visual and MathML text; null when the selection holds no formula. Desktop and mobile chat copy it. */
export function markdownMathSelectionText(selection: Selection, root: Element): string | null {
  if (selection.isCollapsed || selection.rangeCount !== 1) {
    return null
  }
  return markdownMathRangeText(selection.getRangeAt(0), root)
}

/** Range-level entry point for callers that already bounded an overshoot range without mutating `Selection`. */
export function markdownMathRangeText(sourceRange: Range, root: Element): string | null {
  return serializeSelectionRange(sourceRange, root, { requireFormula: true })
}

/** Serializes a DOM range's visible text, preserving block separators, `<pre>` newlines, formula TeX, and optionally list/blockquote markers while skipping hidden/secret/select-none subtrees. */
export function serializeVisibleRangeText(
  sourceRange: Range,
  root: Element,
  options?: { preserveBlockMarkers?: boolean }
): string {
  return (
    serializeSelectionRange(sourceRange, root, {
      preserveBlockMarkers: options?.preserveBlockMarkers === true
    }) ?? ''
  )
}

function serializeSelectionRange(
  sourceRange: Range,
  root: Element,
  options: { requireFormula?: boolean; preserveBlockMarkers?: boolean }
): string | null {
  if (sourceRange.collapsed) {
    return null
  }
  const preserveBlockMarkers = options.preserveBlockMarkers === true
  const range = sourceRange.cloneRange()
  const ancestor = range.commonAncestorContainer
  const container = ancestor instanceof Element ? ancestor : ancestor.parentElement
  if (!container || !root.contains(container)) {
    return null
  }
  const caches = createStyleCaches()
  const containingFormula = container.closest<HTMLElement>('[data-math-source]')
  if (containingFormula && root.contains(containingFormula)) {
    if (
      isHiddenLeaf(containingFormula, caches) ||
      !formulaHasVisibleOverlap(range, containingFormula)
    ) {
      return null
    }
    const source = containingFormula.dataset.mathSource ?? ''
    return preserveBlockMarkers
      ? prependFormulaListMarker(containingFormula, source, range, root, caches)
      : source
  }
  const formulas = collectSelectedFormulas(container, range, caches)
  if (options.requireFormula && !formulas.length) {
    return null
  }
  return serializeRangeWithFormulas(range, root, container, formulas, caches, preserveBlockMarkers)
}

/** Puts the selection on the clipboard as {@link markdownMathSelectionText} when it holds a formula. */
export function copyMarkdownMathSelection(
  event: { defaultPrevented: boolean; clipboardData: DataTransfer | null; preventDefault(): void },
  root: Element
): void {
  if (event.defaultPrevented || !event.clipboardData) {
    return
  }
  const selection = root.ownerDocument.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) {
    return
  }
  const text = markdownMathSelectionText(selection, root)
  if (text !== null) {
    event.clipboardData.setData('text/plain', text)
    event.clipboardData.setData('text/html', '')
    event.preventDefault()
    return
  }
  // When an endpoint drifted into an adjacent formula without selecting a visible glyph (e.g. clipped
  // `.katex-mathml`), rewrite the copy without that formula so native copy cannot leak MathML.
  const range = selection.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) {
    return
  }
  const trim = trimZeroOverlapFormulaEndpoints(range)
  if (!trim) {
    return
  }
  if (trim.empty) {
    event.clipboardData.setData('text/plain', '')
    event.clipboardData.setData('text/html', '')
    event.preventDefault()
    return
  }
  const trimmed = range.cloneRange()
  trimmed.setStart(trim.startNode, trim.startOffset)
  trimmed.setEnd(trim.endNode, trim.endOffset)
  event.clipboardData.setData('text/plain', serializeVisibleRangeText(trimmed, root))
  event.clipboardData.setData('text/html', '')
  event.preventDefault()
}

function serializeRangeWithFormulas(
  range: Range,
  root: Element,
  container: Element,
  formulas: readonly HTMLElement[],
  caches: StyleCaches,
  preserveBlockMarkers: boolean
): string {
  const first = formulas.at(0)
  const last = formulas.at(-1)
  if (first?.contains(range.startContainer)) {
    range.setStartBefore(first)
  }
  if (last?.contains(range.endContainer)) {
    range.setEndAfter(last)
  }
  const markerContext = preserveBlockMarkers ? createBlockMarkerContext(range, root, caches) : null
  const out: SelectionText = {
    ...createSelectionTextBuffer(preserveBlockMarkers),
    admittedFormulas: new Set(formulas),
    caches,
    markerContext
  }
  const enclosingFrames = markerContext ? enclosingBlockMarkerFrames(container, markerContext) : []
  for (const frame of enclosingFrames) {
    out.prefixStack.push(frame)
  }
  if (isClosedDetails(container)) {
    const summary = firstDirectSummary(container, caches)
    if (summary && range.intersectsNode(summary)) {
      appendSelectionText(summary, range, out, false)
    }
  } else {
    appendSelectedChildren(container, range, out)
  }
  out.prefixStack.length -= enclosingFrames.length
  const text = out.parts.join('')
  // Native copy keeps a last row's empty-cell tabs and `<pre>` trailing newlines, but drops a fully empty last row.
  return /(^|\n)\t+$/.test(text) ? text.replace(/\n?\t+$/, '') : text
}

// Chromium's copy starts and ends these on their own line, and adds a blank line after a paragraph.
const LINE_BLOCK_TAGS = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'DIV',
  'BLOCKQUOTE',
  'PRE',
  'HR',
  'SECTION',
  'DETAILS',
  'SUMMARY',
  'DL',
  'DT',
  'DD',
  'UL',
  'OL',
  'LI',
  'TABLE',
  'THEAD',
  'TBODY',
  'TFOOT',
  'TR'
])

/** Separators are held as pending state so adjacent block edges share one break, like native copy. */
type SelectionText = SelectionTextBuffer & {
  admittedFormulas: Set<Element>
  caches: StyleCaches
  markerContext: BlockMarkerContext | null
}

/** Only the boundary children need range checks; the siblings between them are fully selected. */
function appendSelectedChildren(parent: Node, range: Range, out: SelectionText): void {
  const start = boundaryChild(parent, range.startContainer, range.startOffset)
  const end = boundaryChild(parent, range.endContainer, range.endOffset)
  const stop = end && !end.partial ? end.child : null
  for (let child = start ? start.child : parent.firstChild; child && child !== stop;) {
    const isStart = start?.partial === true && child === start.child
    const isEnd = end?.partial === true && child === end.child
    appendSelectionText(child, range, out, !isStart && !isEnd)
    child = isEnd ? null : child.nextSibling
  }
}

// `contained`: the range covers all of node, so its subtree is walked without range checks.
function appendSelectionText(
  node: Node,
  range: Range,
  out: SelectionText,
  contained: boolean
): void {
  if (node instanceof Text) {
    const parent = node.parentElement
    if (parent && (isClosedDetails(parent) || isHiddenLeaf(parent, out.caches))) {
      return
    }
    const end = node === range.endContainer ? range.endOffset : undefined
    const data = node.data.slice(node === range.startContainer ? range.startOffset : 0, end)
    // Text without whitespace reads the same either way, so it skips the style lookup.
    if (!/[\t\n\f\r ]/.test(data) || (parent && elementPreservesNewlines(parent, out.caches))) {
      appendSelectionBufferText(out, data)
      return
    }
    // Like CSS, runs of collapsible whitespace show as one space, and not at a line's edges.
    const collapsed = data.replace(/[\t\n\f\r ]+/g, ' ')
    out.space ||= collapsed.startsWith(' ')
    appendSelectionBufferText(out, collapsed.replace(/^ | $/g, ''))
    out.space ||= collapsed.endsWith(' ')
    return
  }
  if (!(node instanceof Element)) {
    return
  }
  const formula = node.getAttribute('data-math-source')
  if (formula !== null) {
    if (!out.admittedFormulas.has(node)) {
      return
    }
    // Display equations are block spans, so they start and end their own line.
    const lineBreaks = getComputedStyle(node).display === 'block' ? 1 : 0
    out.lineBreaks = Math.max(out.lineBreaks, lineBreaks)
    appendSelectionBufferText(out, formula)
    out.lineBreaks = Math.max(out.lineBreaks, lineBreaks)
    return
  }
  if (node.matches(SELECTION_HIDDEN_SELECTOR) || isOwnSubtreeHidden(node, out.caches)) {
    return
  }
  if (node.tagName === 'BR') {
    // An endpoint at `(br, 0)` sits immediately before the break, not after it.
    if (!contained && range.endContainer === node && range.endOffset === 0) {
      return
    }
    out.space = false
    appendSelectionBufferText(out, '\n')
    return
  }
  // A cell after its row's first is tab-separated unless a br ended its line.
  if (
    /^T[DH]$/.test(node.tagName) &&
    node.previousElementSibling &&
    out.lastChar !== '' &&
    out.lastChar !== '\n'
  ) {
    out.space = false
    appendSelectionBufferText(out, '\t')
  }
  const lineBreaks = LINE_BLOCK_TAGS.has(node.tagName) ? 1 : 0
  out.lineBreaks = Math.max(
    out.lineBreaks,
    blockEnterLineBreaks(node, lineBreaks, out.preserveBlockMarkers)
  )
  const frame = out.markerContext ? elementBlockMarkerFrame(node, out.markerContext) : null
  if (frame) {
    out.prefixStack.push(frame)
  }
  if (isClosedDetails(node)) {
    const summary = firstDirectSummary(node, out.caches)
    if (summary && (contained || range.intersectsNode(summary))) {
      appendSelectionText(summary, range, out, contained)
    }
  } else if (contained) {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      appendSelectionText(child, range, out, true)
    }
  } else {
    appendSelectedChildren(node, range, out)
  }
  if (frame) {
    popSelectionPrefixFrame(out)
  }
  out.lineBreaks = Math.max(
    out.lineBreaks,
    blockExitLineBreaks(node, lineBreaks, out.preserveBlockMarkers)
  )
}
