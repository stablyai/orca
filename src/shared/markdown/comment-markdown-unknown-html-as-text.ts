import { decodeHtmlEntities } from '../text/html-entities'
import { readStartTagAttributes } from '../text/html-start-tag-attributes'

type MarkdownNode = {
  type: string
  value?: string
  children?: MarkdownNode[]
}

const HTML_TAG_NAME_PATTERN =
  /<!--[\s\S]*?(?:-->|$)|<\/?([A-Za-z][A-Za-z0-9-]*)(?:[^"'<>]|"[^"]*"|'[^']*')*>/g

const PHRASING_PARENT_TYPES = new Set([
  'paragraph',
  'heading',
  'emphasis',
  'strong',
  'delete',
  'link',
  'linkReference',
  'tableCell'
])

// Void tags, plus `<p/>`, which HTML renders as a paragraph break.
const SELF_CLOSING_ELEMENT_TAG_NAMES = new Set(['br', 'hr', 'img', 'input', 'source', 'p'])

// A `/` ending an unquoted attribute value belongs to the value: `<a href=https://x.com/>`.
const UNQUOTED_VALUE_SLASH_END_PATTERN = /=\s*[^\s"'=>]*\/>$/

// These elements may legitimately omit their closing tags.
const OPTIONAL_END_TAGS = new Set([
  'p',
  'li',
  'dt',
  'dd',
  'rp',
  'rt',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th'
])

// `<h1> is too big` and `<h1>, <h2>` name tags; `<p>Hello` and a tag ending its line are HTML.
const PROSE_HTML_BLOCK_PATTERN = /^\s*<[^<>]*>(?:[^\S\n]+[^\s<]|\p{P})/u

const HTML_CONTAINERS = ['ul', 'ol', 'dl', 'table', 'ruby', 'div', 'blockquote']

type OpenTag = { offset: number; textOffsets: Set<number> }
type OpenTags = Map<string, OpenTag[]>

function isUnknownTag(name: string | undefined, allowedTagNames: ReadonlySet<string>): boolean {
  return name !== undefined && !allowedTagNames.has(name.toLowerCase())
}

function isSelfClosing(tag: string): boolean {
  return tag.endsWith('/>') && !UNQUOTED_VALUE_SLASH_END_PATTERN.test(tag)
}

/** Unknown tags, and allowed tags whose ignored `/>` would leave an empty or content-swallowing
 * element after sanitize (orca#76345). */
function tagRendersAsText(
  tag: string,
  name: string | undefined,
  allowedTagNames: ReadonlySet<string>
): boolean {
  if (isUnknownTag(name, allowedTagNames)) {
    return true
  }
  return (
    name !== undefined &&
    isSelfClosing(tag) &&
    !tag.startsWith('</') &&
    !SELF_CLOSING_ELEMENT_TAG_NAMES.has(name.toLowerCase())
  )
}

function escapeHtmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Whether this fragment is text on its own. Pairing a named tag needs the whole document. */
export function htmlRendersAsText(html: string, allowedTagNames: ReadonlySet<string>): boolean {
  const { count, literal } = classifyHtml(html, allowedTagNames)
  return count > 0 && count === literal
}

// An input without a checkbox type appears as a checkbox after sanitize.
function isUndrawableVoidTag(tag: string, name: string): boolean {
  if (tag.startsWith('</') || (name !== 'input' && name !== 'img' && name !== 'source')) {
    return false
  }
  const attrs = readStartTagAttributes(tag.slice(name.length + 1, -1))
  if (name !== 'input') {
    return !attrs.get('src')?.trim() && !attrs.get('srcset')?.trim()
  }
  const type = attrs.get('type') ?? ''
  // HTML also accepts numeric references without a trailing semicolon.
  const value = type.includes('&#')
    ? decodeHtmlEntities(type.replace(/(&#(?:x[\da-f]+|\d+));?/gi, '$1;'))
    : type
  return !/^checkbox$/i.test(value)
}

type HtmlTags = {
  count: number
  literal: number
  textOffsets?: Set<number>
  optional?: string
  containers?: OpenTag[]
}

function sameContainers(a: HtmlTags, b: HtmlTags): boolean {
  return (
    a.containers?.length === b.containers?.length &&
    !a.containers?.some((tag, index) => tag !== b.containers?.[index])
  )
}

function classifyHtml(
  html: string,
  allowedTagNames: ReadonlySet<string>,
  open?: OpenTags,
  phrasing = false
): HtmlTags {
  let optional: string | undefined
  let count = 0
  let literal = 0
  const textOffsets = open ? new Set<number>() : undefined
  const readsAsProse = open && (phrasing || PROSE_HTML_BLOCK_PATTERN.test(html))
  for (const { 0: tag, 1: rawName, index: offset } of html.matchAll(HTML_TAG_NAME_PATTERN)) {
    count++
    if (tagRendersAsText(tag, rawName, allowedTagNames)) {
      literal++
      continue
    }
    if (!rawName || !open || !textOffsets) {
      continue
    }
    const name = rawName.toLowerCase()
    const closing = tag.startsWith('</')
    const optionalEnd = OPTIONAL_END_TAGS.has(name)
    if (optionalEnd) {
      // Track block tags only when their closers could consume an earlier inline name.
      if (isSelfClosing(tag) || (!phrasing && !open.get(name)?.length)) {
        continue
      }
      // Tag-shaped text inside a processing instruction or CDATA cannot pair with a real tag.
      if (phrasing && tag.length !== html.length) {
        textOffsets.add(offset)
        continue
      }
      if (!closing && phrasing) {
        optional = name
      }
    } else if (SELF_CLOSING_ELEMENT_TAG_NAMES.has(name)) {
      if (isUndrawableVoidTag(tag, name)) {
        textOffsets.add(offset)
      }
      continue
    }
    if (closing) {
      const partner = open.get(name)?.pop()
      if (partner || optionalEnd) {
        partner?.textOffsets.delete(partner.offset)
        continue
      }
    } else {
      const stack = open.get(name) ?? []
      stack.push({ offset, textOffsets })
      open.set(name, stack)
    }
    if (readsAsProse && (!optionalEnd || phrasing)) {
      textOffsets.add(offset)
    }
  }
  return { count, literal, textOffsets, optional }
}

function bareMention(
  name: string,
  children: MarkdownNode[],
  index: number
): 'plain' | 'punctuated' | undefined {
  const before = children[index - 1]
  const after = children[index + 1]
  if (children[index].value?.length !== name.length + 2 || before?.type !== 'text') {
    return
  }
  const left = before.value ?? ''
  const right = after?.value ?? ''
  if (after && after.type !== 'text') {
    return
  }
  const wrapped = /[\p{Ps}\p{Pi}"']$/u.test(left)
  if (!wrapped && !/\S[ \t]+$/.test(left)) {
    return
  }
  if (!after || /^[ \t]/.test(right)) {
    return wrapped ? 'punctuated' : 'plain'
  }
  const closing =
    /^[\p{Pe}\p{Pf}\p{Terminal_Punctuation}]/u.test(right) || (wrapped && /^["']/.test(right))
  return closing ? 'punctuated' : undefined
}

function replaceUnknownHtml(
  tree: MarkdownNode,
  allowedTagNames: ReadonlySet<string>,
  keepTagNames: boolean
): void {
  const open: OpenTags | undefined = keepTagNames ? new Map() : undefined
  const pending: {
    children: MarkdownNode[]
    index: number
    phrasing: boolean
    tags: HtmlTags
  }[] = []
  // A closing tag can be in a different paragraph or outside the opener's emphasis.
  function visit(parent: MarkdownNode): void {
    const children = parent.children
    if (!children) {
      return
    }
    const phrasing = PHRASING_PARENT_TYPES.has(parent.type)
    let mentions: Map<string, HtmlTags> | undefined
    for (let index = 0; index < children.length; index++) {
      const child = children[index]
      if (child.type === 'html' && child.value) {
        const tags = classifyHtml(child.value, allowedTagNames, open, phrasing)
        const name = tags.optional
        if (name && open) {
          // Optional endings are markup inside a real list or table, even if it closes later.
          for (const key of HTML_CONTAINERS) {
            const container = open.get(key)?.at(-1)
            if (container) {
              tags.containers ??= []
              tags.containers.push(container)
            }
          }
          const mention = bareMention(name, children, index)
          if (mention === 'punctuated') {
            mentions?.delete(name)
          } else {
            mentions ??= new Map()
            const prior = mentions.get(name)
            mentions.set(name, tags)
            // Only unclosed openers in the same context suggest omitted endings.
            if (prior?.textOffsets?.size && sameContainers(prior, tags)) {
              prior.textOffsets.clear()
              continue
            }
            if (!mention) {
              continue
            }
          }
        }
        if (tags.literal || tags.textOffsets?.size) {
          pending.push({ children, index, phrasing, tags })
        }
      } else {
        visit(child)
      }
    }
  }
  visit(tree)
  for (const { children, index, phrasing, tags } of pending) {
    if (tags.containers?.some((tag) => !tag.textOffsets.has(tag.offset))) {
      continue
    }
    const child = children[index]
    const literal = tags.literal + (tags.textOffsets?.size ?? 0)
    if (!literal || !child.value) {
      continue
    }
    if (literal === tags.count) {
      const text: MarkdownNode = { type: 'text', value: child.value }
      children[index] = phrasing ? text : { type: 'paragraph', children: [text] }
    } else {
      // Keep real elements and comments in mixed blocks.
      child.value = child.value.replace(
        HTML_TAG_NAME_PATTERN,
        (match, name: string | undefined, offset: number) =>
          tags.textOffsets?.has(offset) || isUnknownTag(name, allowedTagNames)
            ? escapeHtmlText(match)
            : match
      )
    }
  }
}

/** Render unsupported tags literally so sanitize cannot erase tag-shaped prose. */
export function remarkUnknownHtmlAsText(
  allowedTagNames: ReadonlySet<string>,
  keepTagNames = false
): () => (tree: MarkdownNode) => void {
  return () => (tree) => replaceUnknownHtml(tree, allowedTagNames, keepTagNames)
}
