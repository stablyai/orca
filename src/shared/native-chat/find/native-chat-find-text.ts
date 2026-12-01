import type { Nodes } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import type { Nodes as HtmlNodes } from 'hast'
import { unified } from 'unified'
import type { NativeChatMessage } from '../native-chat-types'
import { nativeChatMessageCopyText } from '../transcript/messages/native-chat-message-copy-text'
import { isNoiseMessage } from '../transcript/messages/native-chat-noise'
import { nativeChatBotMessageCardOf } from '../bot-cards/native-chat-bot-card-kind'
import {
  commentMarkdownAllowedTagNames,
  commentMarkdownSanitizeSchema
} from '../../comment-markdown-sanitize-schema'
import { remarkUnknownHtmlAsText } from '../../comment-markdown-unknown-html-as-text'
import { remarkChatMath } from '../../markdown/chat-markdown-math'
import { buildLocaleLowercaseIndex } from '../../locale-lowercase-index'
import { botMentionLabel, botMentionTokens } from '../../bots/bot-mention-context'
import { BoundedMap } from '../../collections/bounded-map'

const MATH_CLASS_NAMES = new Set(['language-math', 'math-inline', 'math-display'])
const LINK_REF_DEF = /^[ \t]{0,3}\[[^\]]+\]:/m
const FENCE_LINE = /^[ \t]{0,3}(`{3,}|~{3,})/
const HTML_OPEN_TAG = /<([a-z][a-z0-9-]*)\b[^>]*>/gi
const HTML_CLOSE_TAG = /<\/([a-z][a-z0-9-]*)\s*>/gi
const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr'
])

const markdownParser = unified()
  .use(remarkParse)
  .use(remarkGfm, { singleTilde: false })
  .use(remarkChatMath)
const htmlParser = markdownParser()
  .use(remarkUnknownHtmlAsText(commentMarkdownAllowedTagNames))
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(rehypeSanitize, commentMarkdownSanitizeSchema)

/** Reuses parsed segments for unchanged completed markdown blocks across streaming revisions. */
const parsedBlockCache = new BoundedMap<string, readonly string[]>({
  maxEntries: 2048,
  maxBytes: 4 * 1024 * 1024,
  sizeOf: (segments, key) =>
    128 + 2 * (key.length + segments.reduce((sum, segment) => sum + segment.length, 0))
})

let parseBytesObserver: ((bytes: number) => void) | null = null

/** Test-only hook for asserting incremental parsed-byte bounds across streaming revisions. */
export function setNativeChatFindParseObserver(observer: ((bytes: number) => void) | null): void {
  parseBytesObserver = observer
}

/** Find reads people's and the agent's words; tools, reasoning and notices stay out, as in the bar. */
export function nativeChatFindSourceText(message: NativeChatMessage): string | null {
  if (
    (message.role !== 'user' && message.role !== 'assistant') ||
    message.orcaNotice === 'card-answer' ||
    message.automationRun ||
    nativeChatBotMessageCardOf(message) ||
    isNoiseMessage(message)
  ) {
    return null
  }
  const text = nativeChatMessageCopyText(message)
  return text.trim() ? text : null
}

function isRenderedMathNode(node: Nodes | HtmlNodes, inLink: boolean): boolean {
  if (node.type === 'inlineMath') {
    return !inLink && node.data?.mathComplete === true
  }
  if (node.type === 'code' && node.lang === 'math') {
    return true
  }
  if (node.type === 'element') {
    const className = node.properties?.className
    return Array.isArray(className) && className.some((name) => MATH_CLASS_NAMES.has(String(name)))
  }
  return false
}

function botMentionTextFor(node: Nodes | HtmlNodes, source: string): string | null {
  const { start, end } = node.position ?? {}
  if (start?.offset === undefined || end?.offset === undefined) {
    return null
  }
  const isBotLink =
    (node.type === 'link' && node.url.startsWith('bot:')) ||
    (node.type === 'element' &&
      node.tagName === 'a' &&
      typeof node.properties?.href === 'string' &&
      node.properties.href.startsWith('bot:'))
  if (!isBotLink) {
    return null
  }
  const [token] = botMentionTokens(source.slice(start.offset, end.offset))
  return token ? botMentionLabel(token) : null
}

function collectSegments(
  node: Nodes | HtmlNodes,
  source: string,
  segments: string[],
  inLink = false
): void {
  if (
    node.type === 'html' ||
    node.type === 'comment' ||
    node.type === 'raw' ||
    isRenderedMathNode(node, inLink)
  ) {
    return
  }
  const mention = botMentionTextFor(node, source)
  if (mention !== null) {
    segments.push(mention)
    return
  }
  if (node.type === 'inlineMath' && inLink) {
    segments.push(String(node.data?.mathSource ?? node.value))
    return
  }
  if ('value' in node && typeof node.value === 'string') {
    segments.push(node.value)
    return
  }
  if ('children' in node) {
    const childInLink = inLink || node.type === 'link'
    for (const child of node.children) {
      collectSegments(child, source, segments, childInLink)
    }
  }
}

function hasBalancedHtml(text: string): boolean {
  if (!text.includes('<')) {
    return true
  }
  let depth = 0
  for (const match of text.matchAll(HTML_OPEN_TAG)) {
    const tag = match[1]!.toLowerCase()
    if (!VOID_HTML_TAGS.has(tag) && !match[0].endsWith('/>')) {
      depth += 1
    }
  }
  for (const _match of text.matchAll(HTML_CLOSE_TAG)) {
    depth -= 1
  }
  return depth === 0
}

/** Splits source into independently parseable top-level blocks at blank lines outside open fences, math, or HTML. */
function splitStableMarkdownBlocks(source: string): string[] {
  if (!source.includes('\n\n') || LINK_REF_DEF.test(source)) {
    return [source]
  }
  const blocks: string[] = []
  const lines = source.split('\n')
  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0
  let inDollarMath = false
  let inBracketMath = false
  let current: string[] = []
  let currentText = ''

  const flush = (): void => {
    if (current.length > 0) {
      blocks.push(current.join('\n'))
      current = []
      currentText = ''
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (
      fenceChar === null &&
      !inDollarMath &&
      !inBracketMath &&
      trimmed === '' &&
      current.length > 0
    ) {
      currentText = current.join('\n')
      if (hasBalancedHtml(currentText)) {
        flush()
        continue
      }
    }
    current.push(line)
    const fence = FENCE_LINE.exec(line)
    if (fence) {
      const marker = fence[1]!
      if (fenceChar === null && !inDollarMath && !inBracketMath) {
        fenceChar = marker[0] as '`' | '~'
        fenceLen = marker.length
      } else if (fenceChar === marker[0] && marker.length >= fenceLen && trimmed === marker) {
        fenceChar = null
        fenceLen = 0
      }
      continue
    }
    if (fenceChar !== null) {
      continue
    }
    if (trimmed === '$$') {
      inDollarMath = !inDollarMath
    } else if (trimmed.startsWith('\\[') && !trimmed.includes('\\]')) {
      inBracketMath = true
    } else if (inBracketMath && trimmed.includes('\\]')) {
      inBracketMath = false
    }
  }
  flush()
  return blocks.length > 0 ? blocks : [source]
}

function parseBlockSegments(block: string): readonly string[] {
  const cached = parsedBlockCache.get(block)
  if (cached) {
    return cached
  }
  parseBytesObserver?.(block.length)
  const segments: string[] = []
  const tree = markdownParser.parse(block)
  collectSegments(block.includes('<') ? htmlParser.runSync(tree, block) : tree, block, segments)
  parsedBlockCache.set(block, segments)
  return segments
}

/** The text runs a message draws, as find can match them: one per rendered text node. */
export function nativeChatFindSegments(source: string): string[] {
  const blocks = splitStableMarkdownBlocks(source)
  if (blocks.length === 1) {
    return [...parseBlockSegments(blocks[0]!)]
  }
  const segments: string[] = []
  for (const block of blocks) {
    segments.push(...parseBlockSegments(block))
  }
  return segments
}

/** Case-insensitive, non-overlapping, using the same per-character folding as DOM highlighting. */
export function countNativeChatFindMatches(text: string, foldedQuery: string): number {
  if (!foldedQuery) {
    return 0
  }
  const folded = buildLocaleLowercaseIndex(text).text
  let count = 0
  for (
    let at = folded.indexOf(foldedQuery);
    at !== -1;
    at = folded.indexOf(foldedQuery, at + foldedQuery.length)
  ) {
    count += 1
  }
  return count
}

export function foldNativeChatFindQuery(query: string): string {
  return buildLocaleLowercaseIndex(query).text
}

/** Every drawn text run is a literal slice of the source unless an entity, escape, or bot mention rewrote it. */
export function nativeChatFindSourceMayMatch(source: string, foldedQuery: string): boolean {
  return (
    buildLocaleLowercaseIndex(source).text.includes(foldedQuery) ||
    source.includes('&') ||
    source.includes('\\') ||
    source.includes('](bot:')
  )
}

export function countNativeChatFindSegments(
  segments: readonly string[],
  foldedQuery: string
): number {
  let count = 0
  for (const segment of segments) {
    count += countNativeChatFindMatches(segment, foldedQuery)
  }
  return count
}

export function countNativeChatFindText(message: NativeChatMessage, folded: string): number | null {
  const text = nativeChatFindSourceText(message)
  if (text === null) {
    return null
  }
  const source = message.drawnMarkdown ?? text
  return nativeChatFindSourceMayMatch(source, folded)
    ? countNativeChatFindSegments(nativeChatFindSegments(source), folded)
    : 0
}
