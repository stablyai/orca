import {
  createStyleCaches,
  elementPreservesNewlines,
  isHiddenLeaf,
  isOwnSubtreeHidden,
  type StyleCaches
} from '../native-chat/input/quotes/selection-dom-visibility'
import { boundaryChild } from './markdown-math-overlap'

export type ListSelectionPayload = {
  plainText: string
  html: string
}

const HIDDEN_SELECTOR =
  '.select-none, .sr-only, [aria-hidden="true"], [hidden], [data-native-chat-secret], button, textarea, script, style, svg'

const SENTENCE_INTERNAL_RE = /[。！？.!?；;]\s*[^\s)\]}'"”’]/
const SMART_LINE_WIDTH_THRESHOLD = 70

function isWideCodePoint(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0x303e) ||
    (code >= 0x3040 && code <= 0x33ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
  )
}

function displayWidth(text: string): number {
  let width = 0
  for (const ch of text) {
    width += isWideCodePoint(ch.codePointAt(0) ?? 0) ? 2 : 1
  }
  return width
}

function getBulletGlyph(depth: number): string {
  if (depth === 0) {
    return '• '
  }
  if (depth === 1) {
    return '◦ '
  }
  return '▪ '
}

function elementOf(node: Node): Element | null {
  return node instanceof Element ? node : node.parentElement
}

function isInsideCode(node: Node, root: Element): boolean {
  const el = elementOf(node)
  if (!el) {
    return false
  }
  const code = el.closest('pre, code')
  return Boolean(code && root.contains(code))
}

function rangeIntersectsList(range: Range, root: Element): boolean {
  const startEl = elementOf(range.startContainer)
  const endEl = elementOf(range.endContainer)
  const startList = startEl?.closest('li, ul, ol')
  const endList = endEl?.closest('li, ul, ol')
  if ((startList && root.contains(startList)) || (endList && root.contains(endList))) {
    return true
  }
  const container = elementOf(range.commonAncestorContainer)
  if (!container || !root.contains(container)) {
    return false
  }
  for (const li of container.querySelectorAll('li')) {
    if (range.intersectsNode(li)) {
      return true
    }
  }
  return false
}

function extractInlineText(
  node: Node,
  range: Range,
  contained: boolean,
  caches: StyleCaches,
  inPre = false
): string {
  if (node instanceof Text) {
    const parent = node.parentElement
    if (parent && isHiddenLeaf(parent, caches)) {
      return ''
    }
    const start = !contained && node === range.startContainer ? range.startOffset : 0
    const end = !contained && node === range.endContainer ? range.endOffset : node.length
    if (start >= end) {
      return ''
    }
    const raw = node.data.slice(start, end)
    if (inPre || (parent && elementPreservesNewlines(parent, caches))) {
      return raw
    }
    return raw.replace(/[\t\n\f\r ]+/g, ' ')
  }
  if (!(node instanceof Element)) {
    return ''
  }
  if (node.matches(HIDDEN_SELECTOR) || isOwnSubtreeHidden(node, caches)) {
    return ''
  }
  if (node.tagName === 'BR') {
    if (!contained && range.endContainer === node && range.endOffset === 0) {
      return ''
    }
    return '\n'
  }
  if (node instanceof HTMLInputElement && node.type === 'checkbox') {
    return node.checked ? '[x] ' : '[ ] '
  }
  const mathSrc = node.getAttribute('data-math-source')
  if (mathSrc !== null) {
    return mathSrc
  }
  const childPre = inPre || node.tagName === 'PRE' || node.tagName === 'CODE'
  if (contained) {
    let out = ''
    for (let child = node.firstChild; child; child = child.nextSibling) {
      out += extractInlineText(child, range, true, caches, childPre)
    }
    return out
  }
  const start = boundaryChild(node, range.startContainer, range.startOffset)
  const end = boundaryChild(node, range.endContainer, range.endOffset)
  const stop = end && !end.partial ? end.child : null
  let out = ''
  for (let child = start ? start.child : node.firstChild; child && child !== stop; ) {
    const isStart = start?.partial === true && child === start.child
    const isEnd = end?.partial === true && child === end.child
    out += extractInlineText(child, range, !isStart && !isEnd, caches, childPre)
    child = isEnd ? null : child.nextSibling
  }
  return out
}

function cleanLine(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .trim()
}

type ListItemEntry = {
  marker: string
  leadText: string
  nestedBlocks: string[]
  nestedListBlocks: string[]
  hasBreak: boolean
  hasMultiBlock: boolean
}

function shouldExpandItems(items: readonly ListItemEntry[]): boolean {
  if (items.length <= 1) {
    return false
  }
  return items.some((item) => {
    if (item.nestedListBlocks.length > 0 || item.hasMultiBlock || item.hasBreak) {
      return true
    }
    if (displayWidth(item.leadText) >= SMART_LINE_WIDTH_THRESHOLD) {
      return true
    }
    const stripped = item.leadText.replace(/[。！？.!?；;]+$/g, '').trim()
    return SENTENCE_INTERNAL_RE.test(stripped)
  })
}

function selectedChildren(
  parent: Element,
  range: Range,
  contained: boolean
): { node: Node; full: boolean }[] {
  if (contained) {
    return Array.from(parent.childNodes, (node) => ({ node, full: true }))
  }
  const start = boundaryChild(parent, range.startContainer, range.startOffset)
  const end = boundaryChild(parent, range.endContainer, range.endOffset)
  const stop = end && !end.partial ? end.child : null
  const out: { node: Node; full: boolean }[] = []
  for (let child = start ? start.child : parent.firstChild; child && child !== stop; ) {
    const isStart = start?.partial === true && child === start.child
    const isEnd = end?.partial === true && child === end.child
    out.push({ node: child, full: !isStart && !isEnd })
    child = isEnd ? null : child.nextSibling
  }
  return out
}

function serializeListElement(
  listEl: Element,
  range: Range,
  contained: boolean,
  depth: number,
  caches: StyleCaches
): string {
  const ordered = listEl.tagName === 'OL'
  let nextIndex = ordered ? Number(listEl.getAttribute('start')) || 1 : 1
  const items: ListItemEntry[] = []
  const selected = selectedChildren(listEl, range, contained)
  if (ordered && selected.length > 0) {
    // Advance counter past unselected preceding <li> siblings so partial selections keep their numbers.
    for (
      let sib = listEl.firstElementChild;
      sib && sib !== selected[0].node;
      sib = sib.nextElementSibling
    ) {
      if (sib.tagName === 'LI') {
        const val = Number(sib.getAttribute('value'))
        nextIndex = Number.isFinite(val) && val > 0 ? val + 1 : nextIndex + 1
      }
    }
  }

  for (const { node, full } of selected) {
    if (!(node instanceof Element) || node.tagName !== 'LI') {
      continue
    }
    if (node.matches(HIDDEN_SELECTOR) || isOwnSubtreeHidden(node, caches)) {
      continue
    }
    if (!full && !range.intersectsNode(node)) {
      continue
    }

    if (ordered) {
      const explicitVal = Number(node.getAttribute('value'))
      if (Number.isFinite(explicitVal) && explicitVal > 0) {
        nextIndex = explicitVal
      }
    }
    const marker = ordered ? `${nextIndex++}. ` : getBulletGlyph(depth)

    const leadParts: string[] = []
    const nestedBlocks: string[] = []
    const nestedListBlocks: string[] = []
    let hasBreak = false
    let paragraphCount = 0

    for (const child of selectedChildren(node, range, full)) {
      if (child.node instanceof Element) {
        const tag = child.node.tagName
        if (child.node.matches(HIDDEN_SELECTOR) || isOwnSubtreeHidden(child.node, caches)) {
          continue
        }
        if (tag === 'UL' || tag === 'OL') {
          const rendered = serializeListElement(child.node, range, child.full, depth + 1, caches)
          if (rendered) {
            nestedListBlocks.push(rendered)
          }
          continue
        }
        if (tag === 'P' || tag === 'DIV') {
          const text = cleanLine(extractInlineText(child.node, range, child.full, caches))
          if (text) {
            paragraphCount += 1
            if (text.includes('\n')) {
              hasBreak = true
            }
            if (leadParts.length === 0 && paragraphCount === 1) {
              leadParts.push(text)
            } else {
              nestedBlocks.push(text)
            }
          }
          continue
        }
        if (tag === 'PRE') {
          const codeText = extractInlineText(child.node, range, child.full, caches, true).replace(
            /^\n+|\n+$/g,
            ''
          )
          if (codeText) {
            nestedBlocks.push(codeText)
          }
          continue
        }
      }
      const inline = extractInlineText(child.node, range, child.full, caches)
      if (inline.includes('\n')) {
        hasBreak = true
      }
      leadParts.push(inline)
    }

    const leadText = cleanLine(leadParts.join(''))
    if (leadText || nestedBlocks.length > 0 || nestedListBlocks.length > 0) {
      items.push({
        marker,
        leadText,
        nestedBlocks,
        nestedListBlocks,
        hasBreak,
        hasMultiBlock: paragraphCount > 1 || nestedBlocks.length > 0
      })
    }
  }

  if (items.length === 0) {
    return ''
  }
  const expand = shouldExpandItems(items)
  const indent = '  '.repeat(depth)
  const itemStrings = items.map((item) => {
    const parts: string[] = []
    if (item.leadText) {
      parts.push(`${indent}${item.marker}${item.leadText}`)
    }
    for (const block of item.nestedBlocks) {
      parts.push(
        block
          .split('\n')
          .map((line) => (line ? `${indent}  ${line}` : ''))
          .join('\n')
      )
    }
    let result = parts.join(expand ? '\n\n' : '\n')
    for (const nestedList of item.nestedListBlocks) {
      result = result ? `${result}\n${nestedList}` : nestedList
    }
    return result
  })

  return itemStrings.join(expand ? '\n\n' : '\n')
}

function serializeBlocks(
  parent: Element,
  range: Range,
  contained: boolean,
  caches: StyleCaches
): string {
  const blocks: string[] = []
  let inlineBuf = ''
  const flushInline = (): void => {
    const cleaned = cleanLine(inlineBuf)
    inlineBuf = ''
    if (cleaned) {
      blocks.push(cleaned)
    }
  }

  for (const { node, full } of selectedChildren(parent, range, contained)) {
    if (node instanceof Element) {
      if (node.matches(HIDDEN_SELECTOR) || isOwnSubtreeHidden(node, caches)) {
        continue
      }
      const tag = node.tagName
      if (tag === 'UL' || tag === 'OL') {
        flushInline()
        const rendered = serializeListElement(node, range, full, 0, caches)
        if (rendered) {
          blocks.push(rendered)
        }
        continue
      }
      if (tag === 'LI') {
        flushInline()
        // Partial selection directly inside a list container emits sibling <li> nodes.
        const synthetic = serializeListElement(parent, range, contained, 0, caches)
        if (synthetic) {
          blocks.push(synthetic)
        }
        return blocks.join('\n\n')
      }
      if (tag === 'PRE') {
        flushInline()
        const code = extractInlineText(node, range, full, caches, true).replace(/^\n+|\n+$/g, '')
        if (code) {
          blocks.push(code)
        }
        continue
      }
      if (tag === 'P' || tag === 'DIV' || tag === 'BLOCKQUOTE' || /^H[1-6]$/.test(tag)) {
        flushInline()
        if (node.querySelector('ul, ol, pre')) {
          const inner = serializeBlocks(node, range, full, caches)
          if (inner) {
            blocks.push(inner)
          }
        } else {
          const text = cleanLine(extractInlineText(node, range, full, caches))
          if (text) {
            blocks.push(
              tag === 'BLOCKQUOTE'
                ? text
                    .split('\n')
                    .map((line) => (line ? `> ${line}` : '>'))
                    .join('\n')
                : text
            )
          }
        }
        continue
      }
    }
    inlineBuf += extractInlineText(node, range, full, caches)
  }

  flushInline()
  return blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '')
}

function buildHtmlPayload(range: Range, root: Element): string {
  const doc = root.ownerDocument
  const wrapper = doc.createElement('div')
  wrapper.appendChild(range.cloneContents())
  const hasTopLevelLi = Array.from(wrapper.children).some((el) => el.tagName === 'LI')
  if (hasTopLevelLi) {
    const ancestorList = elementOf(range.commonAncestorContainer)?.closest('ul, ol')
    const listTag = ancestorList?.tagName === 'OL' ? 'ol' : 'ul'
    const listWrap = doc.createElement(listTag)
    if (listTag === 'ol' && ancestorList) {
      let start = Number(ancestorList.getAttribute('start')) || 1
      const firstSelectedLi = Array.from(ancestorList.children).find(
        (child) => child.tagName === 'LI' && range.intersectsNode(child)
      )
      for (
        let sib = ancestorList.firstElementChild;
        sib && firstSelectedLi && sib !== firstSelectedLi;
        sib = sib.nextElementSibling
      ) {
        if (sib.tagName === 'LI') {
          const val = Number(sib.getAttribute('value'))
          start = Number.isFinite(val) && val > 0 ? val + 1 : start + 1
        }
      }
      if (start !== 1) {
        listWrap.setAttribute('start', String(start))
      }
    }
    while (wrapper.firstChild) {
      listWrap.appendChild(wrapper.firstChild)
    }
    wrapper.appendChild(listWrap)
  }
  return wrapper.innerHTML
}

/**
 * Serializes a rendered Markdown selection intersecting a list into dual-MIME clipboard data:
 * bulleted/numbered `text/plain` with smart paragraph spacing, plus valid `text/html`.
 * Returns null for non-list or code-only selections so native copy stays untouched.
 */
export function serializeMarkdownListSelection(
  sourceRange: Range,
  root: Element
): ListSelectionPayload | null {
  if (sourceRange.collapsed) {
    return null
  }
  const range = sourceRange.cloneRange()
  const ancestor = elementOf(range.commonAncestorContainer)
  if (!ancestor || !root.contains(ancestor)) {
    return null
  }
  if (isInsideCode(range.startContainer, root) && isInsideCode(range.endContainer, root)) {
    const startCode = elementOf(range.startContainer)?.closest('pre, code')
    const endCode = elementOf(range.endContainer)?.closest('pre, code')
    if (startCode && startCode === endCode) {
      return null
    }
  }
  if (!rangeIntersectsList(range, root)) {
    return null
  }

  const caches = createStyleCaches()
  const startList = ancestor.closest('ul, ol')
  const plainText =
    startList && root.contains(startList) && !ancestor.closest('li')
      ? serializeListElement(startList, range, false, 0, caches)
      : ancestor.tagName === 'LI' && ancestor.parentElement && root.contains(ancestor.parentElement)
        ? serializeListElement(ancestor.parentElement, range, false, 0, caches)
        : serializeBlocks(ancestor, range, false, caches)

  if (!plainText.trim()) {
    return null
  }
  return {
    plainText,
    html: buildHtmlPayload(range, root)
  }
}

/** Rewrites clipboard copy events on Markdown list selections to preserve markers and spacing. */
export function copyMarkdownListSelection(
  event: {
    defaultPrevented: boolean
    clipboardData: Pick<DataTransfer, 'setData'> | null
    preventDefault(): void
  },
  root: Element
): boolean {
  if (event.defaultPrevented || !event.clipboardData) {
    return false
  }
  const selection = root.ownerDocument.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) {
    return false
  }

  const payload = serializeMarkdownListSelection(selection.getRangeAt(0), root)
  if (!payload) {
    return false
  }

  event.clipboardData.setData('text/plain', payload.plainText)
  if (payload.html) {
    event.clipboardData.setData('text/html', payload.html)
  }
  event.preventDefault()
  return true
}
