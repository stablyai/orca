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
import { botMentionLabel, botMentionTokens } from '../../bots/bot-mention-context'
import { BoundedMap } from '../../collections/bounded-map'
import {
  INLINE_CHUNK_TARGET_CHARS,
  splitStableInlineChunks
} from './native-chat-find-inline-chunks'
import {
  appendParsedChunkParts,
  isPurePlainParagraph,
  parseFencedCodeBlock,
  splitPlainTail,
  splitStableMarkdownBlocks,
  type ParsedMarkdownChunk
} from './native-chat-find-markdown-chunks'
import {
  countCachedFindBlock,
  countJoinedFindParts,
  countNativeChatFindMatches,
  countNativeChatFindSegments,
  foldNativeChatFindQuery,
  nativeChatFindSourceMayMatch,
  setNativeChatFindFoldObserver
} from './native-chat-find-match-counter'

export {
  countNativeChatFindMatches,
  countNativeChatFindSegments,
  foldNativeChatFindQuery,
  nativeChatFindSourceMayMatch,
  setNativeChatFindFoldObserver
}

const MATH_CLASS_NAMES = new Set(['language-math', 'math-inline', 'math-display'])

function createMarkdownParser() {
  return unified().use(remarkParse).use(remarkGfm, { singleTilde: false }).use(remarkChatMath)
}
function createHtmlParser(base: ReturnType<typeof createMarkdownParser>) {
  return base()
    .use(remarkUnknownHtmlAsText(commentMarkdownAllowedTagNames))
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRaw)
    .use(rehypeSanitize, commentMarkdownSanitizeSchema)
}

let markdownParser: ReturnType<typeof createMarkdownParser> | null = null
let htmlParser: ReturnType<typeof createHtmlParser> | null = null
const getMarkdownParser = () => (markdownParser ??= createMarkdownParser())
const getHtmlParser = () => (htmlParser ??= createHtmlParser(getMarkdownParser()))

/** Reuses parsed segments for unchanged markdown blocks and inline chunks across streaming revisions. */
const parsedBlockCache = new BoundedMap<string, ParsedMarkdownChunk>({
  maxEntries: 2048,
  maxBytes: 4 * 1024 * 1024,
  sizeOf: (chunk, key) =>
    160 + 2 * (key.length + chunk.segments.reduce((sum, segment) => sum + segment.length, 0))
})

let parseBytesObserver: ((bytes: number) => void) | null = null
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
  return (
    node.type === 'element' &&
    Array.isArray(node.properties?.className) &&
    node.properties.className.some((name) => MATH_CLASS_NAMES.has(String(name)))
  )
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

function isInlineWrapperNode(node: Nodes | HtmlNodes): boolean {
  if (node.type === 'element') {
    return node.tagName !== 'p' && node.tagName !== 'blockquote' && !/^h[1-6]$/.test(node.tagName)
  }
  return !['root', 'paragraph', 'heading', 'blockquote'].includes(node.type)
}

function collectSegments(
  node: Nodes | HtmlNodes,
  source: string,
  segments: string[],
  plainFlags: boolean[],
  inLink = false,
  inInlineWrapper = false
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
    plainFlags.push(false)
    return
  }
  if (node.type === 'inlineMath' && inLink) {
    segments.push(String(node.data?.mathSource ?? node.value))
    plainFlags.push(false)
    return
  }
  if ('value' in node && typeof node.value === 'string') {
    segments.push(node.value)
    plainFlags.push(node.type === 'text' && !inInlineWrapper)
    return
  }
  if ('children' in node) {
    for (const child of node.children) {
      collectSegments(
        child,
        source,
        segments,
        plainFlags,
        inLink || node.type === 'link',
        inInlineWrapper || isInlineWrapperNode(node)
      )
    }
  }
}

function parseSingleMarkdownChunk(chunk: string): ParsedMarkdownChunk {
  if (isPurePlainParagraph(chunk)) {
    const trimmed = chunk.replace(/^ +| +$/g, '')
    return {
      segments: trimmed ? [trimmed] : [],
      startsWithPlainText: true,
      endsWithPlainText: true
    }
  }
  const cached = parsedBlockCache.get(chunk)
  if (cached) {
    return cached
  }
  parseBytesObserver?.(chunk.length)
  const segments: string[] = []
  const plainFlags: boolean[] = []
  const tree = getMarkdownParser().parse(chunk)
  collectSegments(
    chunk.includes('<') ? getHtmlParser().runSync(tree, chunk) : tree,
    chunk,
    segments,
    plainFlags
  )
  const parsed: ParsedMarkdownChunk = {
    segments,
    startsWithPlainText: plainFlags.at(0) === true,
    endsWithPlainText: plainFlags.at(-1) === true
  }
  parsedBlockCache.set(chunk, parsed)
  return parsed
}

function parseBlockSegmentGroups(block: string): {
  groups: string[][]
  endsWithPlainText: boolean
} {
  if (isPurePlainParagraph(block)) {
    const trimmed = block.replace(/^ +| +$/g, '')
    return { groups: trimmed ? [[trimmed]] : [], endsWithPlainText: true }
  }
  const fenced = parseFencedCodeBlock(block)
  if (fenced) {
    return { groups: fenced.segments.map((s) => [s]), endsWithPlainText: false }
  }
  const tailSplit = splitPlainTail(block)
  if (tailSplit) {
    const prefix = parseBlockSegmentGroups(tailSplit.prefix)
    const lastGroup = prefix.groups.at(-1)
    if (prefix.endsWithPlainText && lastGroup) {
      lastGroup.push(tailSplit.tail)
    } else {
      prefix.groups.push([tailSplit.tail])
    }
    return { groups: prefix.groups, endsWithPlainText: true }
  }
  const inlineChunks = splitStableInlineChunks(block)
  if (inlineChunks) {
    const groups: string[][] = []
    let prevEndsPlain = false
    for (let i = 0; i < inlineChunks.length; i++) {
      prevEndsPlain = appendParsedChunkParts(
        groups,
        parseSingleMarkdownChunk(inlineChunks[i]!),
        i === 0 ? null : ' ',
        prevEndsPlain
      )
    }
    return { groups, endsWithPlainText: prevEndsPlain }
  }
  const parsed = parseSingleMarkdownChunk(block)
  return { groups: parsed.segments.map((s) => [s]), endsWithPlainText: parsed.endsWithPlainText }
}

/** The text runs a message draws, as find can match them: one per rendered text node. */
export function nativeChatFindSegments(source: string): string[] {
  const segments: string[] = []
  for (const block of splitStableMarkdownBlocks(source)) {
    for (const group of parseBlockSegmentGroups(block).groups) {
      segments.push(group.length === 1 ? group[0]! : group.join(''))
    }
  }
  return segments
}

function countBlockMatches(block: string, foldedQuery: string): number {
  return countCachedFindBlock(block, foldedQuery, () => {
    if (isPurePlainParagraph(block)) {
      const trimmed = block.replace(/^ +| +$/g, '')
      return trimmed ? countJoinedFindParts([trimmed], foldedQuery) : 0
    }
    const fenced = parseFencedCodeBlock(block)
    if (fenced) {
      return fenced.segments.reduce((sum, seg) => sum + countJoinedFindParts([seg], foldedQuery), 0)
    }
    if (
      block.length <= INLINE_CHUNK_TARGET_CHARS &&
      !nativeChatFindSourceMayMatch(block, foldedQuery)
    ) {
      return 0
    }
    return parseBlockSegmentGroups(block).groups.reduce(
      (sum, group) => sum + countJoinedFindParts(group, foldedQuery),
      0
    )
  })
}

export function countNativeChatFindText(message: NativeChatMessage, folded: string): number | null {
  const text = nativeChatFindSourceText(message)
  if (text === null) {
    return null
  }
  if (!folded) {
    return 0
  }
  const source = message.drawnMarkdown ?? text
  let total = 0
  for (const block of splitStableMarkdownBlocks(source)) {
    total += countBlockMatches(block, folded)
  }
  return total
}
