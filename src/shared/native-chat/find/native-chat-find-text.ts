import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import { unified } from 'unified'
import { visitParents } from 'unist-util-visit-parents'
import type { Nodes, Root } from 'mdast'
import type { VFile } from 'vfile'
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
import { remarkBoundFindHtml, remarkStripFindHtmlComments } from './native-chat-find-html'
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
function remarkFindBotMentions() {
  return (tree: Root, file: VFile) => {
    const source = String(file.value)
    if (!source.includes('](bot:') && !source.includes('](bot-chat:')) {
      return
    }
    visitParents(tree, 'link', (link, ancestors) => {
      const parent = ancestors.at(-1)
      const start = link.position?.start.offset
      const end = link.position?.end.offset
      if (
        !parent ||
        start === undefined ||
        end === undefined ||
        !/^bot(?:-chat)?:/.test(link.url)
      ) {
        return
      }
      const [token] = botMentionTokens(source.slice(start, end))
      if (token) {
        const data = { hName: 'span', orcaBotMention: true }
        const children: Nodes[] = parent.children
        children[children.indexOf(link)] = {
          type: 'text',
          value: botMentionLabel(token),
          data
        }
      }
    })
  }
}
const createMarkdownParser = () =>
  unified()
    .use(remarkParse)
    .use(remarkBoundFindHtml)
    .use(commentMarkdownParsePlugins)
    .use(remarkGfm, { singleTilde: false })
    .use(remarkChatMath)
    .use(remarkFindBotMentions)
const createHtmlParser = (base: ReturnType<typeof createMarkdownParser>) =>
  base()
    .use(remarkUnknownHtmlAsText(commentMarkdownAllowedTagNames))
    .use(remarkStripFindHtmlComments)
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
type FindAstNode = {
  type: string
  value?: unknown
  lang?: string | null
  tagName?: string
  properties?: { className?: unknown }
  data?: { mathComplete?: unknown; mathSource?: unknown; orcaBotMention?: unknown }
  children?: readonly FindAstNode[]
}
function isRenderedMathNode(node: FindAstNode, inLink: boolean): boolean {
  return (
    (node.type === 'inlineMath' && !inLink && node.data?.mathComplete === true) ||
    (node.type === 'code' && node.lang === 'math') ||
    (node.type === 'element' &&
      Array.isArray(node.properties?.className) &&
      node.properties.className.some((name) => MATH_CLASS_NAMES.has(String(name))))
  )
}
function isInlineWrapperNode(node: FindAstNode): boolean {
  return node.type === 'element'
    ? typeof node.tagName === 'string' &&
        !HAST_BLOCK_CONTAINERS.has(node.tagName) &&
        !/^h[1-6]$/.test(node.tagName)
    : !BLOCK_CONTAINERS.has(node.type)
}
function collectSegments(
  node: FindAstNode,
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
  const value =
    node.type === 'inlineMath' && inLink ? String(node.data?.mathSource ?? node.value) : node.value
  if (typeof value === 'string') {
    segments.push(value)
    plainFlags.push(node.type === 'text' && !inInline && !node.data?.orcaBotMention)
    return
  }
  const childLink = inLink || node.type === 'link'
  const childInline = inInline || isInlineWrapperNode(node)
  node.children?.forEach((child) =>
    collectSegments(child, segments, plainFlags, childLink, childInline)
  )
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

export function isNativeChatFindTable(header: string): boolean {
  return getMarkdownParser().parse(header).children[0]?.type === 'table'
}
const sumMatches = (segments: readonly string[], foldedQuery: string): number =>
  segments.reduce((sum, seg) => sum + countNativeChatFindMatches(seg, foldedQuery), 0)
export const nativeChatFindSegments = (source: string): string[] =>
  splitStableMarkdownBlocks(source).flatMap(
    (block) => (parseFencedCodeBlock(block) ?? parseSingleMarkdownChunk(block)).segments
  )

export function countMarkdownBlockMatches(block: string, foldedQuery: string): number {
  const simple = isPurePlainParagraph(block)
    ? parseSingleMarkdownChunk(block)
    : parseFencedCodeBlock(block)
  if (simple) {
    return sumMatches(simple.segments, foldedQuery)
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
