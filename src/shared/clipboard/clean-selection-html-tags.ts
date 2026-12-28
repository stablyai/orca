import {
  isOwnSubtreeHidden,
  type StyleCaches
} from '../native-chat/input/quotes/selection-dom-visibility'

export type SerializedFragment = {
  html: string
  hasBlock: boolean
  hasSemantic: boolean
  blockCount: number
  topTags: Set<string>
}

export const EMPTY_FRAGMENT: SerializedFragment = {
  html: '',
  hasBlock: false,
  hasSemantic: false,
  blockCount: 0,
  topTags: new Set()
}

export const SEMANTIC_INLINE_TAGS = new Set([
  'STRONG',
  'B',
  'EM',
  'I',
  'DEL',
  'S',
  'U',
  'CODE',
  'SUB',
  'SUP'
])

export const SEMANTIC_BLOCK_TAGS = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'PRE',
  'BLOCKQUOTE',
  'UL',
  'OL',
  'LI',
  'TABLE',
  'THEAD',
  'TBODY',
  'TFOOT',
  'TR',
  'TH',
  'TD',
  'DL',
  'DT',
  'DD'
])

export const GENERIC_BLOCK_TAGS = new Set([
  'DIV',
  'SECTION',
  'ARTICLE',
  'MAIN',
  'HEADER',
  'FOOTER',
  'ASIDE',
  'DETAILS',
  'SUMMARY',
  'FIGURE',
  'FIGCAPTION',
  'NAV'
])

export const STRUCTURAL_WHITESPACE_CONTAINERS = new Set([
  'UL',
  'OL',
  'TABLE',
  'THEAD',
  'TBODY',
  'TFOOT',
  'TR',
  'DL'
])

const SKIPPED_ELEMENT_SELECTOR =
  '[data-native-chat-secret], .sr-only, [aria-hidden="true"], button, input, svg'
const SAFE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

export function combineFragments(parts: readonly SerializedFragment[]): SerializedFragment {
  if (parts.length === 0) {
    return EMPTY_FRAGMENT
  }
  if (parts.length === 1) {
    return parts[0]
  }
  let html = ''
  let hasBlock = false
  let hasSemantic = false
  let blockCount = 0
  const topTags = new Set<string>()
  for (const part of parts) {
    html += part.html
    hasBlock ||= part.hasBlock
    hasSemantic ||= part.hasSemantic
    blockCount += part.blockCount
    for (const tag of part.topTags) {
      topTags.add(tag)
    }
  }
  return { html, hasBlock, hasSemantic: hasSemantic || blockCount > 1, blockCount, topTags }
}

export function wrapFragment(
  fragment: SerializedFragment,
  lowerTag: string,
  attrs: string,
  upperTag: string,
  isBlock: boolean
): SerializedFragment {
  return {
    html: `<${lowerTag}${attrs}>${fragment.html}</${lowerTag}>`,
    hasBlock: isBlock || fragment.hasBlock,
    hasSemantic: true,
    blockCount: isBlock ? 1 : fragment.blockCount,
    topTags: new Set([upperTag])
  }
}

export function shouldSkipElement(element: Element, caches: StyleCaches): boolean {
  return isOwnSubtreeHidden(element, caches) || element.matches(SKIPPED_ELEMENT_SELECTOR)
}

export function formatSemanticAttributes(element: Element, tag: string): string {
  if (tag === 'OL') {
    const start = element.getAttribute('start')?.trim()
    return start && /^-?\d+$/.test(start) && start !== '1' ? ` start="${start}"` : ''
  }
  if (tag === 'TD' || tag === 'TH') {
    let attrs = ''
    const colspan = element.getAttribute('colspan')?.trim()
    if (colspan && /^[1-9]\d*$/.test(colspan) && colspan !== '1') {
      attrs += ` colspan="${colspan}"`
    }
    const rowspan = element.getAttribute('rowspan')?.trim()
    if (rowspan && /^[1-9]\d*$/.test(rowspan) && rowspan !== '1') {
      attrs += ` rowspan="${rowspan}"`
    }
    return attrs
  }
  return ''
}

export function sanitizeLinkHref(rawHref: string | null): string | null {
  const trimmed = rawHref?.trim() ?? ''
  if (!trimmed) {
    return null
  }
  try {
    return SAFE_LINK_PROTOCOLS.has(new URL(trimmed).protocol) ? trimmed : null
  } catch {
    return null
  }
}

export function escapeHtmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function escapeHtmlAttr(value: string): string {
  return escapeHtmlText(value).replace(/"/g, '&quot;')
}
