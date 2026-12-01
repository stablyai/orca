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
import { commentMarkdownParsePlugins } from '../../comment-markdown-parse-plugins'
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
  isPurePlainParagraph,
  parseFencedCodeBlock,
  splitStableMarkdownBlocks,
  type ParsedMarkdownChunk
} from './native-chat-find-markdown-chunks'
import {
  countNativeChatFindMatches,
  nativeChatFindSourceMayMatch,
  scoreFindChunkStep,
  trimAsciiSpaces
} from './native-chat-find-match-counter'

export {
  countNativeChatFindMatches,
  foldNativeChatFindQuery,
  nativeChatFindSourceMayMatch,
  setNativeChatFindFoldObserver
} from './native-chat-find-match-counter'

const MATH_CLASS_NAMES = new Set(['language-math', 'math-inline', 'math-display'])
const BLOCK_CONTAINERS = new Set(['root', 'paragraph', 'heading', 'blockquote', 'list', 'listItem'])
const HAST_BLOCK_CONTAINERS = new Set(['p', 'blockquote', 'ul', 'ol', 'li'])
const MENTION_SKIPPED = new Set(['code', 'inlineCode', 'html', 'math', 'inlineMath'])

type MentionNode = {
  type: string
  url?: string
  value?: string
  position?: { start?: { offset?: number }; end?: { offset?: number } }
  data?: { hName?: string; orcaBotMention?: true }
  children?: MentionNode[]
}

function transformBotMentionLinks(node: MentionNode, source: string): void {
  if (MENTION_SKIPPED.has(node.type) || !node.children) {
    return
  }
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i]!
    const { start, end } = child.position ?? {}
    if (
      child.type === 'link' &&
      start?.offset !== undefined &&
      end?.offset !== undefined &&
      typeof child.url === 'string' &&
      (child.url.startsWith('bot:') || child.url.startsWith('bot-chat:'))
    ) {
      const [token] = botMentionTokens(source.slice(start.offset, end.offset))
      if (token) {
        node.children[i] = {
          type: 'text',
          value: botMentionLabel(token),
          data: { hName: 'span', orcaBotMention: true }
        }
        continue
      }
    }
    transformBotMentionLinks(child, source)
  }
}

const createMarkdownParser = () =>
  unified()
    .use(remarkParse)
    .use(commentMarkdownParsePlugins)
    .use(remarkGfm, { singleTilde: false })
    .use(remarkChatMath)
    .use(() => (tree: MentionNode, file: { value: unknown }) => {
      const source = String(file.value)
      if (source.includes('](bot:') || source.includes('](bot-chat:')) {
        transformBotMentionLinks(tree, source)
      }
    })

const createHtmlParser = (base: ReturnType<typeof createMarkdownParser>) =>
  base()
    .use(remarkUnknownHtmlAsText(commentMarkdownAllowedTagNames))
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRaw)
    .use(rehypeSanitize, commentMarkdownSanitizeSchema)

let markdownParser: ReturnType<typeof createMarkdownParser> | null = null
let htmlParser: ReturnType<typeof createHtmlParser> | null = null
const getMarkdownParser = () => (markdownParser ??= createMarkdownParser())
const getHtmlParser = () => (htmlParser ??= createHtmlParser(getMarkdownParser()))

const parsedBlockCache = new BoundedMap<string, ParsedMarkdownChunk>({
  maxEntries: 2048,
  maxBytes: 4 * 1024 * 1024,
  sizeOf: (chunk, key) =>
    160 + 2 * (key.length + chunk.segments.reduce((sum, s) => sum + s.length, 0))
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
  return (
    (node.type === 'inlineMath' && !inLink && node.data?.mathComplete === true) ||
    (node.type === 'code' && node.lang === 'math') ||
    (node.type === 'element' &&
      Array.isArray(node.properties?.className) &&
      node.properties.className.some((name) => MATH_CLASS_NAMES.has(String(name))))
  )
}

function isInlineWrapperNode(node: Nodes | HtmlNodes): boolean {
  return node.type === 'element'
    ? !HAST_BLOCK_CONTAINERS.has(node.tagName) && !/^h[1-6]$/.test(node.tagName)
    : !BLOCK_CONTAINERS.has(node.type)
}

function collectSegments(
  node: Nodes | HtmlNodes,
  segments: string[],
  plainFlags: boolean[],
  inLink = false,
  inInline = false
): void {
  if (
    node.type === 'html' ||
    node.type === 'comment' ||
    node.type === 'raw' ||
    isRenderedMathNode(node, inLink)
  ) {
    return
  }
  if (node.type === 'inlineMath' && inLink) {
    segments.push(String(node.data?.mathSource ?? node.value))
    plainFlags.push(false)
    return
  }
  if ('value' in node && typeof node.value === 'string') {
    const data = 'data' in node ? node.data : undefined
    segments.push(node.value)
    plainFlags.push(
      node.type === 'text' &&
        !inInline &&
        !(typeof data === 'object' && data !== null && 'orcaBotMention' in data)
    )
    return
  }
  if ('children' in node) {
    for (const child of node.children) {
      collectSegments(
        child,
        segments,
        plainFlags,
        inLink || node.type === 'link',
        inInline || isInlineWrapperNode(node)
      )
    }
  }
}

export function parseSingleMarkdownChunk(chunk: string): ParsedMarkdownChunk {
  if (isPurePlainParagraph(chunk)) {
    const trimmed = trimAsciiSpaces(chunk)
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
    chunk.includes('<')
      ? getHtmlParser().runSync(tree, chunk)
      : getMarkdownParser().runSync(tree, chunk),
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

const sumMatches = (segments: readonly string[], foldedQuery: string): number =>
  segments.reduce((sum, seg) => sum + countNativeChatFindMatches(seg, foldedQuery), 0)

export const nativeChatFindSegments = (source: string): string[] =>
  splitStableMarkdownBlocks(source).flatMap(
    (block) => (parseFencedCodeBlock(block) ?? parseSingleMarkdownChunk(block)).segments
  )

export function countMarkdownBlockMatches(block: string, foldedQuery: string): number {
  if (isPurePlainParagraph(block)) {
    const trimmed = trimAsciiSpaces(block)
    return trimmed ? countNativeChatFindMatches(trimmed, foldedQuery) : 0
  }
  const fenced = parseFencedCodeBlock(block)
  if (fenced) {
    return sumMatches(fenced.segments, foldedQuery)
  }
  if (
    block.length <= INLINE_CHUNK_TARGET_CHARS &&
    !nativeChatFindSourceMayMatch(block, foldedQuery)
  ) {
    return 0
  }
  const inlineChunks = splitStableInlineChunks(block)
  if (!inlineChunks) {
    return sumMatches(parseSingleMarkdownChunk(block).segments, foldedQuery)
  }
  let total = 0
  let carry = ''
  let prevEndsPlain = false
  for (let i = 0; i < inlineChunks.length; i++) {
    const p = parseSingleMarkdownChunk(inlineChunks[i]!)
    const s = scoreFindChunkStep(
      carry,
      prevEndsPlain,
      i === 0 ? '' : ' ',
      p.segments,
      p.startsWithPlainText,
      p.endsWithPlainText,
      foldedQuery
    )
    total += s.count
    carry = s.carry
    prevEndsPlain = s.endsPlain
  }
  return total
}

export function countNativeChatFindText(message: NativeChatMessage, folded: string): number | null {
  const text = nativeChatFindSourceText(message)
  return text === null
    ? null
    : folded
      ? splitStableMarkdownBlocks(message.drawnMarkdown ?? text).reduce(
          (sum, block) => sum + countMarkdownBlockMatches(block, folded),
          0
        )
      : 0
}
