import { parseJsonOrNull } from '../../../json/parse-json-or-null'
import { isPlainRecord } from '../../../validation/plain-record'
import type { NativeChatMessage } from '../../native-chat-types'
import { isNativeChatTemporaryUserMessage } from '../pending-sends/native-chat-pending-sends'

const OPEN = '<send_user_message_question_reply>'
const CLOSE = '</send_user_message_question_reply>'

export type CodexQuestionReply = { question: string; answer: string }

/** Match the original block, before removing any reply quote or attachment tokens. */
export function codexQuestionRepliesForMessage(
  message: NativeChatMessage
): CodexQuestionReply[] | null {
  const [block] = message.blocks
  if (
    message.role !== 'user' ||
    message.source !== 'transcript' ||
    message.from ||
    message.asker ||
    message.drawnMarkdown !== undefined ||
    message.blocks.length !== 1 ||
    block?.type !== 'text' ||
    block.providerFrame ||
    isNativeChatTemporaryUserMessage(message)
  ) {
    return null
  }
  return parseCodexQuestionReplies(block.text)
}

/** Codex saves a batch of answers as one user message. Never hide part of an unfamiliar payload. */
function parseCodexQuestionReplies(text: string): CodexQuestionReply[] | null {
  const body = text.trim()
  if (!body.startsWith(OPEN) || !body.endsWith(CLOSE)) {
    return null
  }
  const items = parseJsonOrNull(body.slice(OPEN.length, -CLOSE.length))
  if (!Array.isArray(items) || items.length === 0) {
    return null
  }
  const replies: CodexQuestionReply[] = []
  for (const item of items) {
    if (!isPlainRecord(item)) {
      return null
    }
    const { question, answer } = item
    if (
      typeof question !== 'string' ||
      !question.trim() ||
      typeof answer !== 'string' ||
      !answer.trim() ||
      ('questionItemId' in item && typeof item.questionItemId !== 'string') ||
      Object.keys(item).some(
        (key) => key !== 'question' && key !== 'answer' && key !== 'questionItemId'
      )
    ) {
      return null
    }
    // A bare CR disappears in rendered code. Preserve the line break for display and Find.
    replies.push({
      question: question.replaceAll(/\r(?!\n)/g, '\n'),
      answer: answer.replaceAll(/\r(?!\n)/g, '\n')
    })
  }
  return replies
}
