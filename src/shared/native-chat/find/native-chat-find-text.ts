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

const MATH_CLASS_NAMES = new Set(['language-math', 'math-inline', 'math-display'])

const markdownParser = unified()
  .use(remarkParse)
  .use(remarkGfm, { singleTilde: false })
  .use(remarkChatMath)
const htmlParser = markdownParser()
  .use(remarkUnknownHtmlAsText(commentMarkdownAllowedTagNames))
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(rehypeSanitize, commentMarkdownSanitizeSchema)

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

function collectSegments(node: Nodes | HtmlNodes, segments: string[], inLink = false): void {
  if (
    node.type === 'html' ||
    node.type === 'comment' ||
    node.type === 'raw' ||
    isRenderedMathNode(node, inLink)
  ) {
    return
  }
  if ('value' in node && typeof node.value === 'string') {
    segments.push(node.value)
    return
  }
  if ('children' in node) {
    const childInLink = inLink || node.type === 'link'
    for (const child of node.children) {
      collectSegments(child, segments, childInLink)
    }
  }
}

/** The text runs a message draws, as find can match them: one per rendered text node. */
export function nativeChatFindSegments(source: string): string[] {
  const segments: string[] = []
  const tree = markdownParser.parse(source)
  collectSegments(source.includes('<') ? htmlParser.runSync(tree, source) : tree, segments)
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

/** Every drawn text run is a literal slice of the source unless an entity or escape rewrote it, so
 *  a source without the query and without either needs no parse. */
export function nativeChatFindSourceMayMatch(source: string, foldedQuery: string): boolean {
  return (
    buildLocaleLowercaseIndex(source).text.includes(foldedQuery) ||
    source.includes('&') ||
    source.includes('\\')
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
