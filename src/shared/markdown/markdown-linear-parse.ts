import type { Element, ElementContent, Nodes, Root } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { renderToHtml } from '@pierre/words/no-math'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import { unified, type PluggableList } from 'unified'
import { commentMarkdownSanitizeSchema } from './comment-markdown-sanitize-schema'

/** Blocks larger than this switch from remark to the linear WASM Markdown parser. */
export const LINEAR_PARSE_MIN_CHARS = 4_000

const textDecoder = new TextDecoder()

const COMMON_HTML_ATTRIBUTES = ['title', 'dir', 'lang', 'id'] as const
const EXTRA_TAG_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  ol: ['start'],
  td: ['colspan', 'rowspan'],
  th: ['colspan', 'rowspan']
}

const URL_ATTRIBUTE_TAGS: Readonly<Record<string, readonly string[] | null>> = {
  action: ['form'],
  background: null,
  cite: ['blockquote', 'del', 'ins', 'q'],
  formAction: ['button', 'input'],
  href: ['a', 'area', 'base', 'link'],
  icon: ['command'],
  longDesc: ['frame', 'iframe', 'img'],
  manifest: ['html'],
  poster: ['video'],
  profile: ['head'],
  src: ['audio', 'embed', 'frame', 'iframe', 'img', 'input', 'script', 'source', 'track', 'video'],
  useMap: ['img', 'input', 'object'],
  xLinkHref: null
}

function buildAllowedHtml(): Readonly<Record<string, readonly string[]>> {
  const allowed: Record<string, readonly string[]> = {}
  const schemaAttrs = commentMarkdownSanitizeSchema.attributes ?? {}
  for (const tagName of commentMarkdownSanitizeSchema.tagNames ?? []) {
    const lower = tagName.toLowerCase()
    const attrs = new Set<string>(COMMON_HTML_ATTRIBUTES)
    for (const extra of EXTRA_TAG_ATTRIBUTES[lower] ?? []) {
      attrs.add(extra)
    }
    for (const entry of schemaAttrs[lower] ?? []) {
      const rawName = Array.isArray(entry) ? entry[0] : entry
      if (typeof rawName !== 'string') {
        continue
      }
      const htmlName = rawName === 'className' ? 'class' : rawName.toLowerCase()
      if (/^[a-z_:][a-z\d:._-]*$/.test(htmlName)) {
        attrs.add(htmlName)
      }
    }
    allowed[lower] = [...attrs]
  }
  return allowed
}

const LINEAR_ALLOWED_HTML = buildAllowedHtml()

function escapedParagraphHast(source: string): Root {
  const lines = source.split(/\r?\n/)
  const children: ElementContent[] = []
  for (let index = 0; index < lines.length; index++) {
    if (index > 0) {
      children.push({ type: 'element', tagName: 'br', properties: {}, children: [] })
    }
    if (lines[index].length > 0) {
      children.push({ type: 'text', value: lines[index] })
    }
  }
  return {
    type: 'root',
    children: [{ type: 'element', tagName: 'p', properties: {}, children }]
  }
}

let wasmUnavailable = false

/** Parses Markdown linearly into a hast fragment, falling back to plain text on WASM failure. */
export function markdownLinearHast(source: string): Root {
  if (wasmUnavailable) {
    return escapedParagraphHast(source)
  }
  try {
    const html = textDecoder.decode(
      renderToHtml(source, { allowedHtml: LINEAR_ALLOWED_HTML, cjk: true })
    )
    return fromHtml(html, { fragment: true })
  } catch (error) {
    if (
      typeof WebAssembly === 'undefined' ||
      error instanceof WebAssembly.CompileError ||
      error instanceof WebAssembly.LinkError
    ) {
      wasmUnavailable = true
    }
    return escapedParagraphHast(source)
  }
}

/** Drops rehype-raw for already-parsed hast trees and always guarantees rehype-sanitize runs. */
export function linearMarkdownRehypePlugins(
  plugins: PluggableList | null | undefined
): PluggableList {
  const filtered = (plugins ?? []).filter(
    (plugin) => (Array.isArray(plugin) ? plugin[0] : plugin) !== rehypeRaw
  )
  const hasSanitize = filtered.some(
    (plugin) => (Array.isArray(plugin) ? plugin[0] : plugin) === rehypeSanitize
  )
  return hasSanitize ? filtered : [...filtered, [rehypeSanitize, commentMarkdownSanitizeSchema]]
}

function isHastRoot(node: unknown): node is Root {
  return (
    typeof node === 'object' &&
    node !== null &&
    'type' in node &&
    node.type === 'root' &&
    'children' in node &&
    Array.isArray(node.children)
  )
}

/** Builds a reusable sanitizer for linear hast trees, dropping rehype-raw to avoid re-parsing. */
export function createLinearMarkdownSanitizer(
  plugins?: PluggableList | null
): (tree: Root) => Root {
  const processor = unified().use(linearMarkdownRehypePlugins(plugins))
  return (tree: Root) => {
    const result = processor.runSync(tree)
    return isHastRoot(result) ? result : { type: 'root', children: [] }
  }
}

let defaultLinearSanitizer: ((tree: Root) => Root) | null = null

/** Runs the default comment Markdown sanitize schema over a linear hast tree. */
export function sanitizeLinearMarkdownHast(tree: Root): Root {
  defaultLinearSanitizer ??= createLinearMarkdownSanitizer()
  return defaultLinearSanitizer(tree)
}

export type LinearUrlTransform = (
  url: string,
  key: string,
  node: Element
) => string | null | undefined

/** Applies urlTransform to URL attributes on a hast tree in place. */
export function applyMarkdownUrlTransform(node: Nodes, urlTransform: LinearUrlTransform): void {
  if (!('children' in node)) {
    return
  }
  for (const child of node.children) {
    if (child.type !== 'element') {
      continue
    }
    const { properties } = child
    for (const key in properties) {
      if (!Object.hasOwn(URL_ATTRIBUTE_TAGS, key)) {
        continue
      }
      const tags = URL_ATTRIBUTE_TAGS[key]
      if (tags === null || tags.includes(child.tagName)) {
        const transformed = urlTransform(String(properties[key] ?? ''), key, child)
        if (transformed == null) {
          delete properties[key]
        } else {
          properties[key] = transformed
        }
      }
    }
    applyMarkdownUrlTransform(child, urlTransform)
  }
}
