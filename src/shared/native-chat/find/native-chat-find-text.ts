import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import type { Nodes } from 'hast'
import type { Root } from 'mdast'
import type { NativeChatMessage } from '../native-chat-types'
import { nativeChatMessageCopyText } from '../transcript/messages/native-chat-message-copy-text'
import { isNoiseMessage } from '../transcript/messages/native-chat-noise'
import { nativeChatBotMessageCardOf } from '../bot-cards/native-chat-bot-card-kind'
import {
  chatMarkdownRemarkPlugins,
  commentMarkdownRehypePlugins
} from '../../markdown/chat-markdown-pipeline'
import { NATIVE_CHAT_FIND_SEGMENT_BREAK } from './native-chat-find-match-count'
import { plainMarkdownParagraphText } from '../../markdown/plain-markdown-paragraph'
import { boundUnclosedHtmlComments } from '../../markdown/markdown-html-comment-guard'
import {
  CLAUDE_INSIGHT_TITLE,
  quoteClaudeInsights,
  takeClaudeInsightHeading
} from '../../markdown/claude-insight-quotes'
import { agentMessageDisplayText } from '../../agent-session/view/messages/agent-message-display-text'
import { nativeChatReplyAttachmentDisplay } from '../attachments/native-chat-reply-attachment-display'
import {
  nativeChatFindCardName,
  stripNativeChatAttachmentTokens
} from '../attachments/native-chat-text-attachment-references'
import { showSlackCodeEscapes } from '../../connectors/slack-message-markup'

const MATH_CLASS_NAMES = new Set(['language-math', 'math-inline', 'math-display'])

function remarkInsightTitles(): (tree: Root) => void {
  return (tree) => {
    for (const node of tree.children) {
      if (takeClaudeInsightHeading(node)) {
        node.children.unshift({
          type: 'paragraph',
          children: [{ type: 'text', value: CLAUDE_INSIGHT_TITLE }]
        })
      }
    }
  }
}

let processor: ReturnType<typeof createProcessor> | null = null
function createProcessor() {
  return unified()
    .use(remarkParse)
    .use(chatMarkdownRemarkPlugins)
    .use(remarkInsightTitles)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(commentMarkdownRehypePlugins)
}

/** A drawn row's prose, and the paths of the files a reply shows as cards; null for rows drawn otherwise. */
function drawnRow(message: NativeChatMessage): { text: string; paths: string[] } | null {
  if (
    (message.role !== 'user' && message.role !== 'assistant') ||
    message.restartContinuation ||
    message.orcaNotice === 'card-answer' ||
    message.automationRun ||
    nativeChatBotMessageCardOf(message) ||
    isNoiseMessage(message)
  ) {
    return null
  }
  const raw =
    message.drawnMarkdown ??
    agentMessageDisplayText(message.blocks, message.from, message.shortened) ??
    nativeChatMessageCopyText(message)
  // Rows draw their `@` files as cards, not as the raw path.
  if (message.from) {
    return { text: raw, paths: [] }
  }
  return message.role === 'user'
    ? { text: stripNativeChatAttachmentTokens(raw), paths: [] }
    : nativeChatReplyAttachmentDisplay(raw)
}

/** The markdown a stored message draws in the transcript as prose, or null for rows drawn otherwise. */
export function nativeChatFindSource(message: NativeChatMessage): string | null {
  const text = drawnRow(message)?.text
  return text?.trim() ? text : null
}

/** Everything Find counts for a stored message, in drawn order: its prose, then its reply cards' names. */
export function nativeChatFindMessageText(message: NativeChatMessage): string {
  const row = drawnRow(message)
  if (!row) {
    return ''
  }
  const names = row.paths.flatMap((path) => nativeChatFindCardName(path) ?? [])
  const prose = row.text.trim()
    ? [nativeChatFindText(row.text, message.drawnMarkdown !== undefined)]
    : []
  return [...prose, ...names].join(NATIVE_CHAT_FIND_SEGMENT_BREAK)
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

// A blank line separates paragraphs in the rendered transcript. Leave line breaks within them to remark.
function plainFindText(markdown: string): string | null {
  let start = 0
  let result = ''
  for (;;) {
    const end = markdown.indexOf('\n\n', start)
    const text = plainMarkdownParagraphText(markdown.slice(start, end === -1 ? undefined : end))
    if (text === null) {
      return null
    }
    if (end === -1) {
      return result + text
    }
    result += text + NATIVE_CHAT_FIND_SEGMENT_BREAK
    start = end + 2
  }
}

/** The text runs drawn by the transcript, with the same breaks between matches; `slackMessage` when
 *  `markdown` is a Slack message's drawn form. */
export function nativeChatFindText(markdown: string, slackMessage: boolean): string {
  const plain = plainFindText(markdown)
  if (plain !== null) {
    return plain
  }
  processor ??= createProcessor()
  const source = boundUnclosedHtmlComments(quoteClaudeInsights(markdown, false))
  const tree = processor.parse(source)
  if (slackMessage) {
    showSlackCodeEscapes(tree)
  }
  const segments: string[] = []
  collect(processor.runSync(tree, source), segments, false)
  return segments.join(NATIVE_CHAT_FIND_SEGMENT_BREAK)
}
