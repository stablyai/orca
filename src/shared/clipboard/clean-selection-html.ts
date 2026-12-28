import { boundaryChild } from '../markdown/markdown-math-overlap'
import {
  createStyleCaches,
  elementPreservesNewlines,
  firstDirectSummary,
  isClosedDetails,
  isHiddenLeaf,
  isSelectableElement,
  type StyleCaches
} from '../native-chat/input/quotes/selection-dom-visibility'
import {
  combineFragments,
  EMPTY_FRAGMENT,
  escapeHtmlAttr,
  escapeHtmlText,
  formatSemanticAttributes,
  GENERIC_BLOCK_TAGS,
  sanitizeLinkHref,
  SEMANTIC_BLOCK_TAGS,
  SEMANTIC_INLINE_TAGS,
  shouldSkipElement,
  STRUCTURAL_WHITESPACE_CONTAINERS,
  wrapFragment,
  type SerializedFragment
} from './clean-selection-html-tags'

/**
 * Serializes the visible, selectable content of `range` as clean semantic HTML with all
 * presentation attributes stripped. Returns `null` when the selection is unformatted plain text.
 */
export function serializeCleanSelectionHtml(range: Range): string | null {
  if (range.collapsed) {
    return null
  }
  const caches = createStyleCaches()
  const container = range.commonAncestorContainer
  let fragment: SerializedFragment
  let ancestorStart: Element | null

  if (container instanceof Text) {
    const parent = container.parentElement
    const inPre = parent !== null && elementPreservesNewlines(parent, caches)
    fragment = serializeTextNode(container, range, caches, inPre)
    ancestorStart = parent
  } else if (container instanceof Element) {
    if (shouldSkipElement(container, caches)) {
      return null
    }
    const inPre = elementPreservesNewlines(container, caches)
    fragment = serializeSelectedChildren(container, range, caches, inPre)
    ancestorStart = container
  } else {
    return null
  }

  if (!fragment.html) {
    return null
  }
  const wrapped = wrapEnclosingSemanticAncestors(fragment, ancestorStart, caches)
  return wrapped.hasSemantic ? wrapped.html : null
}

function serializeSelectedChildren(
  parent: Element,
  range: Range,
  caches: StyleCaches,
  inPre: boolean
): SerializedFragment {
  if (isClosedDetails(parent)) {
    const summary = firstDirectSummary(parent, caches)
    return summary && range.intersectsNode(summary)
      ? serializeNode(summary, range, false, caches, inPre)
      : EMPTY_FRAGMENT
  }
  const start = boundaryChild(parent, range.startContainer, range.startOffset)
  const end = boundaryChild(parent, range.endContainer, range.endOffset)
  const stop = end && !end.partial ? end.child : null
  const parts: SerializedFragment[] = []
  for (let child = start ? start.child : parent.firstChild; child && child !== stop;) {
    const isStart = start?.partial === true && child === start.child
    const isEnd = end?.partial === true && child === end.child
    const piece = serializeNode(child, range, !isStart && !isEnd, caches, inPre)
    if (piece.html) {
      parts.push(piece)
    }
    child = isEnd ? null : child.nextSibling
  }
  return combineFragments(parts)
}

function serializeAllChildren(
  parent: Element,
  range: Range,
  caches: StyleCaches,
  inPre: boolean
): SerializedFragment {
  if (isClosedDetails(parent)) {
    const summary = firstDirectSummary(parent, caches)
    return summary ? serializeNode(summary, range, true, caches, inPre) : EMPTY_FRAGMENT
  }
  const parts: SerializedFragment[] = []
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    const piece = serializeNode(child, range, true, caches, inPre)
    if (piece.html) {
      parts.push(piece)
    }
  }
  return combineFragments(parts)
}

function serializeNode(
  node: Node,
  range: Range,
  contained: boolean,
  caches: StyleCaches,
  inPre: boolean
): SerializedFragment {
  if (node instanceof Text) {
    return serializeTextNode(node, range, caches, inPre)
  }
  if (!(node instanceof Element) || shouldSkipElement(node, caches)) {
    return EMPTY_FRAGMENT
  }
  const tag = node.tagName
  if (tag === 'BR') {
    if (isHiddenLeaf(node, caches) || !isSelectableElement(node, caches)) {
      return EMPTY_FRAGMENT
    }
    return {
      html: '<br>',
      hasBlock: false,
      hasSemantic: true,
      blockCount: 0,
      topTags: new Set(['BR'])
    }
  }
  if (tag === 'HR') {
    return isHiddenLeaf(node, caches)
      ? EMPTY_FRAGMENT
      : { html: '<hr>', hasBlock: true, hasSemantic: true, blockCount: 1, topTags: new Set(['HR']) }
  }

  const childInPre = inPre || tag === 'PRE' || elementPreservesNewlines(node, caches)
  const children = contained
    ? serializeAllChildren(node, range, caches, childInPre)
    : serializeSelectedChildren(node, range, caches, childInPre)
  if (!children.html) {
    return EMPTY_FRAGMENT
  }

  if (tag === 'A') {
    const href = sanitizeLinkHref(node.getAttribute('href'))
    return href
      ? wrapFragment(children, 'a', ` href="${escapeHtmlAttr(href)}"`, 'A', false)
      : children
  }
  if (SEMANTIC_INLINE_TAGS.has(tag)) {
    return wrapFragment(children, tag.toLowerCase(), '', tag, false)
  }
  if (SEMANTIC_BLOCK_TAGS.has(tag)) {
    return wrapFragment(children, tag.toLowerCase(), formatSemanticAttributes(node, tag), tag, true)
  }
  if (GENERIC_BLOCK_TAGS.has(tag)) {
    return children.hasBlock
      ? children
      : {
          html: `<div>${children.html}</div>`,
          hasBlock: true,
          hasSemantic: children.hasSemantic,
          blockCount: 1,
          topTags: new Set(['DIV'])
        }
  }
  return children
}

function serializeTextNode(
  node: Text,
  range: Range,
  caches: StyleCaches,
  inPre: boolean
): SerializedFragment {
  const parent = node.parentElement
  if (
    parent &&
    (isClosedDetails(parent) ||
      isHiddenLeaf(parent, caches) ||
      !isSelectableElement(parent, caches))
  ) {
    return EMPTY_FRAGMENT
  }
  const start = node === range.startContainer ? range.startOffset : 0
  const end = node === range.endContainer ? range.endOffset : node.data.length
  const text = node.data.slice(start, end)
  if (
    !text ||
    (!inPre &&
      parent &&
      STRUCTURAL_WHITESPACE_CONTAINERS.has(parent.tagName) &&
      /^[\t\n\f\r ]+$/.test(text))
  ) {
    return EMPTY_FRAGMENT
  }
  return {
    html: escapeHtmlText(text),
    hasBlock: false,
    hasSemantic: false,
    blockCount: 0,
    topTags: new Set()
  }
}

function wrapEnclosingSemanticAncestors(
  initial: SerializedFragment,
  start: Element | null,
  caches: StyleCaches
): SerializedFragment {
  let fragment = initial
  for (
    let el = start;
    el && el.tagName !== 'BODY' && el.tagName !== 'HTML';
    el = el.parentElement
  ) {
    if (shouldSkipElement(el, caches)) {
      return EMPTY_FRAGMENT
    }
    const tag = el.tagName
    if (tag === 'A') {
      const href = sanitizeLinkHref(el.getAttribute('href'))
      if (href) {
        fragment = wrapFragment(fragment, 'a', ` href="${escapeHtmlAttr(href)}"`, 'A', false)
      }
    } else if (SEMANTIC_INLINE_TAGS.has(tag)) {
      fragment = wrapFragment(fragment, tag.toLowerCase(), '', tag, false)
    } else if (tag === 'PRE' && fragment.html.includes('\n')) {
      fragment = wrapFragment(fragment, 'pre', '', 'PRE', true)
    } else if ((tag === 'UL' || tag === 'OL') && fragment.topTags.has('LI')) {
      fragment = wrapFragment(
        fragment,
        tag.toLowerCase(),
        formatSemanticAttributes(el, tag),
        tag,
        true
      )
    } else if (tag === 'TR' && (fragment.topTags.has('TD') || fragment.topTags.has('TH'))) {
      fragment = wrapFragment(fragment, 'tr', '', 'TR', true)
    } else if (
      (tag === 'THEAD' || tag === 'TBODY' || tag === 'TFOOT') &&
      fragment.topTags.has('TR')
    ) {
      fragment = wrapFragment(fragment, tag.toLowerCase(), '', tag, true)
    } else if (
      tag === 'TABLE' &&
      (fragment.topTags.has('TR') ||
        fragment.topTags.has('THEAD') ||
        fragment.topTags.has('TBODY') ||
        fragment.topTags.has('TFOOT'))
    ) {
      fragment = wrapFragment(fragment, 'table', '', 'TABLE', true)
    } else if (tag === 'BLOCKQUOTE' && fragment.hasBlock) {
      fragment = wrapFragment(fragment, 'blockquote', '', 'BLOCKQUOTE', true)
    }
  }
  return fragment
}
