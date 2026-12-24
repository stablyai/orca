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

/** The HTML with each tag outside `allowedTagNames` replaced; comments and allowed tags stay. */
export function replaceUnknownTags(
  html: string,
  allowedTagNames: ReadonlySet<string>,
  replacement: (tag: string, offset: number) => string
): string {
  return html.replace(HTML_TAG_NAME_PATTERN, (match, name: string | undefined, offset: number) =>
    isUnknownTag(name, allowedTagNames) ? replacement(match, offset) : match
  )
}

function classifyHtml(
  html: string,
  allowedTagNames: ReadonlySet<string>
): 'none' | 'text-only' | 'mixed' {
  let hasText = false
  let hasOther = false
  for (const match of html.matchAll(HTML_TAG_NAME_PATTERN)) {
    if (tagRendersAsText(match[0], match[1], allowedTagNames)) {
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

function replaceUnknownHtml(parent: MarkdownNode, allowedTagNames: ReadonlySet<string>): void {
  const children = parent.children
  if (!children) {
    return
  }
  const isPhrasingParent = PHRASING_PARENT_TYPES.has(parent.type)
  for (let index = 0; index < children.length; index++) {
    const child = children[index]
    if (child.type !== 'html' || !child.value) {
      replaceUnknownHtml(child, allowedTagNames)
      continue
    }
    const kind = classifyHtml(child.value, allowedTagNames)
    if (kind === 'text-only') {
      const text: MarkdownNode = { type: 'text', value: child.value }
      children[index] = isPhrasingParent ? text : { type: 'paragraph', children: [text] }
    } else if (kind === 'mixed') {
      // Escape unknown tags only so allowed HTML/comments in mixed blocks retain their rendering.
      child.value = replaceUnknownTags(child.value, allowedTagNames, escapeHtmlText)
    }
  }
}

/** Render unsupported tags literally so sanitize cannot erase tag-shaped prose. */
export function remarkUnknownHtmlAsText(
  allowedTagNames: ReadonlySet<string>
): () => (tree: MarkdownNode) => void {
  return () => (tree) => replaceUnknownHtml(tree, allowedTagNames)
}
