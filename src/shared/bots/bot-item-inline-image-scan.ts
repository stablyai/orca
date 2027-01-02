// Scans Markdown for image destinations rendered on the desktop Bot Item surface by running the
// same preprocessing (Claude Insight quoting, unclosed-comment guard) and chat Remark/Rehype HAST
// pipeline used by NativeChatMarkdown, then visiting only surviving `<img>` elements and valid
// `carousel` fences in document order.
import type { Element, Nodes } from 'hast'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import {
  chatMarkdownRemarkPlugins,
  commentMarkdownRehypePlugins
} from '../markdown/chat-markdown-pipeline'
import { quoteClaudeInsights } from '../markdown/claude-insight-quotes'
import {
  isMarkdownCarouselLanguage,
  parseMarkdownImageCarousel
} from '../markdown/markdown-carousel'
import { boundUnclosedHtmlComments } from '../markdown/markdown-html-comment-guard'

const RAW_HTML_IMAGE_TAG = /<img\b/i
const SAFE_IMAGE_URL_PROTOCOL = /^(https?|ircs?|mailto|xmpp)$/i
const CODE_LANGUAGE_CLASS_PATTERN = /(?:^|\s)language-([^\s]+)/

type ChatHastProcessor = ReturnType<typeof createProcessor>

let cachedProcessor: ChatHastProcessor | null = null

function createProcessor() {
  return unified()
    .use(remarkParse)
    .use(chatMarkdownRemarkPlugins)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(commentMarkdownRehypePlugins)
    .freeze()
}

function getProcessor(): ChatHastProcessor {
  cachedProcessor ??= createProcessor()
  return cachedProcessor
}

/** Mirrors react-markdown's `defaultUrlTransform` without pulling React into `src/shared`. */
function safeMarkdownImageUrl(value: string): string {
  const colon = value.indexOf(':')
  const questionMark = value.indexOf('?')
  const numberSign = value.indexOf('#')
  const slash = value.indexOf('/')
  if (
    colon === -1 ||
    (slash !== -1 && colon > slash) ||
    (questionMark !== -1 && colon > questionMark) ||
    (numberSign !== -1 && colon > numberSign) ||
    SAFE_IMAGE_URL_PROTOCOL.test(value.slice(0, colon))
  ) {
    return value
  }
  return ''
}

function elementText(node: Nodes): string {
  if (node.type === 'text') {
    return node.value
  }
  if ('children' in node) {
    return node.children.map(elementText).join('')
  }
  return ''
}

function elementClassName(element: Element): string | undefined {
  const classes = element.properties.className
  if (Array.isArray(classes)) {
    const joined = classes.filter((item): item is string => typeof item === 'string').join(' ')
    return joined || undefined
  }
  return typeof classes === 'string' && classes ? classes : undefined
}

/** Mirrors `CommentMarkdownDocumentPre`: only the first `language-*` token on the first child counts. */
function preCodeBlockInfo(pre: Element): { element: Element; language: string | undefined } | null {
  const first = pre.children[0]
  if (!first || first.type !== 'element') {
    return null
  }
  return {
    element: first,
    language: elementClassName(first)?.match(CODE_LANGUAGE_CLASS_PATTERN)?.[1]
  }
}

function visitRenderedImages(node: Nodes, visit: (destination: string) => void): void {
  if (node.type === 'element') {
    if (node.tagName === 'img') {
      const rawSrc = typeof node.properties.src === 'string' ? node.properties.src : ''
      const src = rawSrc ? safeMarkdownImageUrl(rawSrc) : ''
      if (src) {
        visit(src)
      }
      return
    }
    if (node.tagName === 'pre') {
      const codeBlock = preCodeBlockInfo(node)
      if (codeBlock?.language) {
        if (isMarkdownCarouselLanguage(codeBlock.language)) {
          const slides = parseMarkdownImageCarousel(elementText(codeBlock.element))
          if (slides) {
            for (const slide of slides) {
              visit(slide.src)
            }
            return
          }
        }
        // NativeChatCodeBlock replaces `<pre>` children with highlighted text whenever both
        // `language` and extracted text are non-empty, discarding raw `<img>` descendants.
        if (elementText(node)) {
          return
        }
      }
    }
  }
  if ('children' in node) {
    for (const child of node.children) {
      visitRenderedImages(child, visit)
    }
  }
}

/** Fast syntactic pre-check: false guarantees neither `<img>` nor `carousel` slides can render. */
export function mayContainMarkdownImage(markdown: string): boolean {
  return Boolean(markdown) && (markdown.includes('![') || RAW_HTML_IMAGE_TAG.test(markdown))
}

/** Visits every desktop-rendered Markdown image destination in rendered document order. */
export function forEachMarkdownImageDestination(
  markdown: string,
  visit: (destination: string) => void
): void {
  if (!mayContainMarkdownImage(markdown)) {
    return
  }
  const source = boundUnclosedHtmlComments(quoteClaudeInsights(markdown, false))
  let tree: Nodes
  try {
    const processor = getProcessor()
    tree = processor.runSync(processor.parse(source), source)
  } catch {
    // An unparseable document renders no images; leave every attachment in the bottom strip.
    return
  }
  visitRenderedImages(tree, visit)
}
