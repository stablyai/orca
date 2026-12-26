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

// Sanitize draws any input as a checkbox, and an image or source only from its URL.
const UNDRAWABLE_VOID_TAG_PATTERN =
  /^<(?:img|input|source)\b(?!.*\b(?:src(?:set)?\s*=|type\s*=\s*["']?checkbox))/is

// `<h1> is too big` and `<ul>, <li>` name tags; `<p>Hello` and a tag ending its line are HTML.
const PROSE_HTML_BLOCK_PATTERN = /^\s*<[^<>]*>(?:[^\S\n]+[^\s<]|\p{P})/u

/** A parent's tags with no partner yet, and by name the places in `lone` of the open ones. */
type TagScope = {
  lone: { offset: number; textOffsets: Set<number> }[]
  open: Map<string, number[]>
}

function isUnknownTag(name: string | undefined, allowedTagNames: ReadonlySet<string>): boolean {
  return name !== undefined && !allowedTagNames.has(name.toLowerCase())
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
    tag.endsWith('/>') &&
    !tag.startsWith('</') &&
    !SELF_CLOSING_ELEMENT_TAG_NAMES.has(name.toLowerCase()) &&
    !UNQUOTED_VALUE_SLASH_END_PATTERN.test(tag)
  )
}

function escapeHtmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function classifyHtml(
  html: string,
  allowedTagNames: ReadonlySet<string>,
  textOffsets?: ReadonlySet<number>
): 'none' | 'text-only' | 'mixed' {
  let hasText = false
  let hasOther = false
  for (const match of html.matchAll(HTML_TAG_NAME_PATTERN)) {
    if (textOffsets?.has(match.index) || tagRendersAsText(match[0], match[1], allowedTagNames)) {
      hasText = true
    } else {
      hasOther = true
    }
  }
  return hasText ? (hasOther ? 'mixed' : 'text-only') : 'none'
}

/** Whether the transform replaces this whole HTML node with text, so no raw HTML reaches rendering. */
export function htmlRendersAsText(html: string, allowedTagNames: ReadonlySet<string>): boolean {
  return classifyHtml(html, allowedTagNames) === 'text-only'
}

/** Offsets of allowed tags to show as text: prose names them, and no pair closes or holds them. */
function findNamedTags(
  html: string,
  readsAsProse: boolean,
  allowedTagNames: ReadonlySet<string>,
  scopes: readonly TagScope[]
): Set<number> {
  const [{ lone, open }] = scopes
  const textOffsets = new Set<number>()
  for (const { 0: tag, 1: rawName, index: offset } of html.matchAll(HTML_TAG_NAME_PATTERN)) {
    const name = rawName?.toLowerCase() ?? ''
    if (UNDRAWABLE_VOID_TAG_PATTERN.test(tag)) {
      textOffsets.add(offset)
    }
    const isVoid = SELF_CLOSING_ELEMENT_TAG_NAMES.has(name) && (name !== 'p' || tag.endsWith('/>'))
    if (!name || isVoid || tagRendersAsText(tag, name, allowedTagNames)) {
      continue
    }
    const isCloser = tag.startsWith('</')
    // `text</details>` in a paragraph closes a tag of the parent around it.
    const scope = isCloser
      ? scopes.find((candidate) => candidate.open.get(name)?.length)
      : undefined
    const opener = scope?.open.get(name)?.pop()
    if (opener !== undefined) {
      scope?.lone.splice(opener).forEach((inner) => inner.textOffsets.delete(inner.offset))
      continue
    }
    if (!isCloser) {
      open.set(name, open.get(name) ?? [])
      open.get(name)?.push(lone.length)
    }
    lone.push({ offset, textOffsets })
    if (readsAsProse) {
      textOffsets.add(offset)
    }
  }
  return textOffsets
}

function replaceUnknownHtml(
  parent: MarkdownNode,
  allowedTagNames: ReadonlySet<string>,
  outerScopes: readonly TagScope[] = []
): void {
  const children = parent.children
  if (!children) {
    return
  }
  const isPhrasingParent = PHRASING_PARENT_TYPES.has(parent.type)
  const scopes: TagScope[] = [{ lone: [], open: new Map() }, ...outerScopes]
  const namedTags = new Map<MarkdownNode, Set<number>>()
  for (const child of children) {
    if (child.type === 'html' && child.value) {
      const readsAsProse = isPhrasingParent || PROSE_HTML_BLOCK_PATTERN.test(child.value)
      namedTags.set(child, findNamedTags(child.value, readsAsProse, allowedTagNames, scopes))
    } else {
      replaceUnknownHtml(child, allowedTagNames, scopes)
    }
  }
  for (let index = 0; index < children.length; index++) {
    const child = children[index]
    const textOffsets = namedTags.get(child)
    if (!child.value || !textOffsets) {
      continue
    }
    const kind = classifyHtml(child.value, allowedTagNames, textOffsets)
    if (kind === 'text-only') {
      const text: MarkdownNode = { type: 'text', value: child.value }
      children[index] = isPhrasingParent ? text : { type: 'paragraph', children: [text] }
    } else if (kind === 'mixed') {
      // Escape unknown tags only so allowed HTML/comments in mixed blocks retain their rendering.
      child.value = child.value.replace(
        HTML_TAG_NAME_PATTERN,
        (match, name: string | undefined, offset: number) =>
          textOffsets.has(offset) || isUnknownTag(name, allowedTagNames)
            ? escapeHtmlText(match)
            : match
      )
    }
  }
}

/** Render unsupported tags literally so sanitize cannot erase tag-shaped prose. */
export function remarkUnknownHtmlAsText(
  allowedTagNames: ReadonlySet<string>
): () => (tree: MarkdownNode) => void {
  return () => (tree) => replaceUnknownHtml(tree, allowedTagNames)
}
