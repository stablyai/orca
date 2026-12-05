import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import type { Nodes } from 'hast'
import type { NativeChatMessage } from '../native-chat-types'
import { nativeChatMessageCopyText } from '../transcript/messages/native-chat-message-copy-text'
import { isNoiseMessage } from '../transcript/messages/native-chat-noise'
import { nativeChatBotMessageCardOf } from '../bot-cards/native-chat-bot-card-kind'
import {
  chatMarkdownRemarkPlugins,
  commentMarkdownRehypePlugins
} from '../../markdown/chat-markdown-pipeline'
import { NATIVE_CHAT_FIND_SEGMENT_BREAK } from './native-chat-find-match-count'
import { boundUnclosedHtmlComments } from '../../markdown/markdown-html-comment-guard'
import {
  LINEAR_PARSE_MIN_CHARS,
  splitMarkdownLinearBlocks
} from '../../markdown/markdown-stream-block-split'
import type * as LinearMarkdown from '../../markdown/markdown-linear-parse'
import { agentMessageDisplayText } from '../../agent-session/view/messages/agent-message-display-text'

type LinearMarkdownModule = typeof LinearMarkdown

let linearMarkdownPromise: Promise<LinearMarkdownModule> | null = null

function loadLinearMarkdown(): Promise<LinearMarkdownModule> {
  return (linearMarkdownPromise ??= import('../../markdown/markdown-linear-parse.js').catch(
    (error) => {
      linearMarkdownPromise = null
      throw error
    }
  ))
}

const MATH_CLASS_NAMES = new Set(['language-math', 'math-inline', 'math-display'])

let processor: ReturnType<typeof createProcessor> | null = null
function createProcessor() {
  return unified()
    .use(remarkParse)
    .use(chatMarkdownRemarkPlugins)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(commentMarkdownRehypePlugins)
}

/** The markdown a stored message draws in the transcript as prose, or null for rows drawn otherwise. */
export function nativeChatFindSource(message: NativeChatMessage): string | null {
  if (
    (message.role !== 'user' && message.role !== 'assistant') ||
    message.orcaNotice === 'card-answer' ||
    message.automationRun ||
    nativeChatBotMessageCardOf(message) ||
    isNoiseMessage(message)
  ) {
    return null
  }
  const text =
    message.drawnMarkdown ??
    agentMessageDisplayText(message.blocks, message.from, message.shortened) ??
    nativeChatMessageCopyText(message)
  return text.trim() ? text : null
}

function isMath(node: Nodes): boolean {
  const className = node.type === 'element' ? node.properties.className : undefined
  return Array.isArray(className) && className.some((name) => MATH_CLASS_NAMES.has(String(name)))
}

function collect(node: Nodes, out: string[], inCode: boolean): void {
  if (node.type === 'text') {
    if (inCode) {
      out[out.length - 1] += node.value
    } else if (node.value.trim()) {
      out.push(node.value)
    }
    return
  }
  if ((node.type !== 'element' && node.type !== 'root') || isMath(node)) {
    return
  }
  // Code is highlighted into spans; Find joins them, so it is one run of text.
  const opensCode = !inCode && node.type === 'element' && node.tagName === 'code'
  if (opensCode) {
    out.push('')
  }
  for (const child of node.children) {
    collect(child, out, inCode || opensCode)
  }
}

/** The text runs a message's markdown draws, one parse through the transcript's own pipeline. */
export async function nativeChatFindText(markdown: string): Promise<string> {
  const segments: string[] = []
  if (markdown.length > LINEAR_PARSE_MIN_CHARS) {
    let linear: LinearMarkdownModule | null = null
    for (const block of splitMarkdownLinearBlocks(markdown)) {
      if (block.text.length > LINEAR_PARSE_MIN_CHARS) {
        linear ??= await loadLinearMarkdown()
        collect(
          linear.sanitizeLinearMarkdownHast(linear.markdownLinearHast(block.text)),
          segments,
          false
        )
      } else {
        processor ??= createProcessor()
        const source = boundUnclosedHtmlComments(block.text)
        collect(processor.runSync(processor.parse(source), source), segments, false)
      }
    }
    return segments.join(NATIVE_CHAT_FIND_SEGMENT_BREAK)
  }
  processor ??= createProcessor()
  const source = boundUnclosedHtmlComments(markdown)
  collect(processor.runSync(processor.parse(source), source), segments, false)
  return segments.join(NATIVE_CHAT_FIND_SEGMENT_BREAK)
}
