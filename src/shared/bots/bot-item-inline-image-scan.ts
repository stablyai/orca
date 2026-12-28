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
const LANGUAGE_CLASS_PREFIX = 'language-'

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

function carouselCodeElement(pre: Element): Element | null {
  const first = pre.children[0]
  if (!first || first.type !== 'element' || first.tagName !== 'code') {
    return null
  }
  const classes = first.properties.className
  const list = Array.isArray(classes) ? classes : typeof classes === 'string' ? [classes] : []
  for (const item of list) {
    if (
      typeof item === 'string' &&
      item.startsWith(LANGUAGE_CLASS_PREFIX) &&
      isMarkdownCarouselLanguage(item.slice(LANGUAGE_CLASS_PREFIX.length))
    ) {
      return first
    }
  }
  return null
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
      const code = carouselCodeElement(node)
      if (code) {
        const slides = parseMarkdownImageCarousel(elementText(code))
        if (slides) {
          for (const slide of slides) {
            visit(slide.src)
          }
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
