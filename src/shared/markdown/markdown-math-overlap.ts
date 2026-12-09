import {
  firstDirectSummary,
  isClosedDetails,
  isHiddenLeaf,
  type StyleCaches
} from '../native-chat/input/quotes/selection-dom-visibility'

const ZERO_WIDTH_RE = /[\u200b\ufeff]+/g
const SKIPPED_FORMULA_CONTAINERS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'TEXTAREA',
  'SELECT',
  'OPTION',
  'IFRAME'
])
const PAINTED_KATEX_SELECTOR =
  'svg, .rule, .katex-rule, .frac-line, .overline-line, .underline-line, .hline, .katex-hline, .hdashline, .katex-hdashline, .vertical-separator, .katex-stretchy'

export type FormulaEndpointTrim =
  | { empty: true }
  | { empty: false; startNode: Node; startOffset: number; endNode: Node; endOffset: number }

/** Locates a boundary point once per parent so walks avoid per-child `intersectsNode` calls. */
export function boundaryChild(
  parent: Node,
  container: Node,
  offset: number
): { child: Node | null; partial: boolean } | undefined {
  if (container === parent) {
    return { child: parent.childNodes[offset] ?? null, partial: false }
  }
  let child: Node | null = container
  while (child && child.parentNode !== parent) {
    child = child.parentNode
  }
  return child ? { child, partial: true } : undefined
}

/** Collects visible `[data-math-source]` formulas intersecting `range` by walking only the selected child intervals, deferring style checks until a formula is found. */
export function collectSelectedFormulas(
  container: Element,
  range: Range,
  caches: StyleCaches
): HTMLElement[] {
  if (
    range.commonAncestorContainer instanceof Text &&
    !container.hasAttribute('data-math-source')
  ) {
    return []
  }
  const found: HTMLElement[] = []
  const visit = (node: Node, contained: boolean): void => {
    if (
      !(node instanceof Element) ||
      node.hasAttribute('hidden') ||
      SKIPPED_FORMULA_CONTAINERS.has(node.tagName)
    ) {
      return
    }
    if (node.hasAttribute('data-math-source')) {
      if (
        node instanceof HTMLElement &&
        !isHiddenLeaf(node, caches) &&
        (contained || formulaHasVisibleOverlap(range, node))
      ) {
        found.push(node)
      }
      return
    }
    if (isClosedDetails(node)) {
      const summary = firstDirectSummary(node, caches)
      if (summary && (contained || range.intersectsNode(summary))) {
        visit(summary, contained)
      }
      return
    }
    if (contained) {
      if (!node.querySelector('[data-math-source]')) {
        return
      }
      for (let child = node.firstElementChild; child; child = child.nextElementSibling) {
        visit(child, true)
      }
      return
    }
    const start = boundaryChild(node, range.startContainer, range.startOffset)
    const end = boundaryChild(node, range.endContainer, range.endOffset)
    const stop = end && !end.partial ? end.child : null
    for (let child = start ? start.child : node.firstChild; child && child !== stop;) {
      const isStart = start?.partial === true && child === start.child
      const isEnd = end?.partial === true && child === end.child
      visit(child, !isStart && !isEnd)
      child = isEnd ? null : child.nextSibling
    }
  }
  visit(container, false)
  return found
}

/** Compares range boundary points (including element offsets) against `.katex-html`, excluding KaTeX U+200B `.vlist-s` spacers while counting painted `<svg>` and border-drawn glyphs. */
export function formulaHasVisibleOverlap(range: Range, element: Element): boolean {
  const visual = element.querySelector('.katex-html') ?? element
  const visualRange = element.ownerDocument.createRange()
  visualRange.selectNodeContents(visual)
  if (
    range.compareBoundaryPoints(Range.END_TO_START, visualRange) >= 0 ||
    range.compareBoundaryPoints(Range.START_TO_END, visualRange) <= 0
  ) {
    return false
  }
  const startsInside = range.compareBoundaryPoints(Range.START_TO_START, visualRange) > 0
  const endsInside = range.compareBoundaryPoints(Range.END_TO_END, visualRange) < 0
  if (!startsInside && !endsInside) {
    return true
  }
  if (startsInside) {
    visualRange.setStart(range.startContainer, range.startOffset)
  }
  if (endsInside) {
    visualRange.setEnd(range.endContainer, range.endOffset)
  }
  if (visualRange.toString().replace(ZERO_WIDTH_RE, '').length > 0) {
    return true
  }
  for (const painted of visual.querySelectorAll(PAINTED_KATEX_SELECTOR)) {
    if (visualRange.intersectsNode(painted)) {
      return true
    }
  }
  return false
}

/** Shrinks a range endpoint outside an adjacent `[data-math-source]` when it entered without selecting any visible glyph; returns `{ empty: true }` if the entire range lies inside one zero-overlap formula. */
export function trimZeroOverlapFormulaEndpoints(range: Range): FormulaEndpointTrim | null {
  let startNode = range.startContainer
  let startOffset = range.startOffset
  let endNode = range.endContainer
  let endOffset = range.endOffset

  const startEl = startNode instanceof Element ? startNode : startNode.parentElement
  const startFormula = startEl?.closest('[data-math-source]') ?? null
  const endEl = endNode instanceof Element ? endNode : endNode.parentElement
  const endFormula = endEl?.closest('[data-math-source]') ?? null

  if (startFormula && startFormula === endFormula) {
    return formulaHasVisibleOverlap(range, startFormula) ? null : { empty: true }
  }

  let changed = false
  if (startFormula && !formulaHasVisibleOverlap(range, startFormula) && startFormula.parentNode) {
    startNode = startFormula.parentNode
    startOffset = childIndex(startFormula) + 1
    changed = true
  }
  if (endFormula && !formulaHasVisibleOverlap(range, endFormula) && endFormula.parentNode) {
    endNode = endFormula.parentNode
    endOffset = childIndex(endFormula)
    changed = true
  }
  return changed ? { empty: false, startNode, startOffset, endNode, endOffset } : null
}

const mathCheckedCopyEvents = new WeakMap<object, Set<Element>>()

/** True when an inner `copyMarkdownMathSelection` already verified `range` has no formulas or zero-overlap formula endpoints on this native copy event. */
export function wasCopyEventMathChecked(event: { nativeEvent?: Event }, range: Range): boolean {
  const checkedRoots = mathCheckedCopyEvents.get(event.nativeEvent ?? event)
  if (!checkedRoots) {
    return false
  }
  for (const checkedRoot of checkedRoots) {
    if (checkedRoot.contains(range.commonAncestorContainer)) {
      return true
    }
  }
  return false
}

export function recordMathCheckedRoot(event: { nativeEvent?: Event }, root: Element): void {
  const key: object = event.nativeEvent ?? event
  let roots = mathCheckedCopyEvents.get(key)
  if (!roots) {
    roots = new Set()
    mathCheckedCopyEvents.set(key, roots)
  }
  roots.add(root)
}

/** True when any element matching `selector` intersects `range`, walking only the selected child slice. */
export function hasIntersectingSelector(
  container: Element,
  range: Range,
  selector: string
): boolean {
  const visit = (node: Node, contained: boolean): boolean => {
    if (!(node instanceof Element)) {
      return false
    }
    if (node.matches(selector)) {
      return contained || range.intersectsNode(node)
    }
    if (contained) {
      return node.querySelector(selector) !== null
    }
    const start = boundaryChild(node, range.startContainer, range.startOffset)
    const end = boundaryChild(node, range.endContainer, range.endOffset)
    const stop = end && !end.partial ? end.child : null
    for (let child = start ? start.child : node.firstChild; child && child !== stop;) {
      const isStart = start?.partial === true && child === start.child
      const isEnd = end?.partial === true && child === end.child
      if (visit(child, !isStart && !isEnd)) {
        return true
      }
      child = isEnd ? null : child.nextSibling
    }
    return false
  }
  return visit(container, false)
}

function childIndex(node: Node): number {
  let index = 0
  for (let prev = node.previousSibling; prev; prev = prev.previousSibling) {
    index += 1
  }
  return index
}
