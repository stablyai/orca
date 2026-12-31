import type { NativeChatBlock } from '../native-chat-types'

const REPLY_OPEN = '<send_user_message_question_reply>'
const REPLY_CLOSE = '</send_user_message_question_reply>'

/** Turn Codex's tagged question-answer payload into quote/answer markdown; malformed text stays untouched. */
export function formatCodexQuestionReplyText(text: string): string {
  const body = text.trim()
  if (!body.startsWith(REPLY_OPEN) || !body.endsWith(REPLY_CLOSE)) {
    return text
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(body.slice(REPLY_OPEN.length, -REPLY_CLOSE.length))
  } catch {
    return text
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return text
  }
  const answers: { question: string; answer: string }[] = []
  for (const item of parsed) {
    if (typeof item !== 'object' || item === null) {
      return text
    }
    const question = 'question' in item ? item.question : undefined
    const answer = 'answer' in item ? item.answer : undefined
    if (
      typeof question !== 'string' ||
      typeof answer !== 'string' ||
      question.trim().length === 0 ||
      answer.trim().length === 0
    ) {
      return text
    }
    answers.push({ question, answer })
  }
  return answers
    .map(({ question, answer }) => {
      const quote = question
        .split(/\r\n|\n|\r/)
        .map((line) => `> ${line}`)
        .join('\n')
      return `${quote}\n\n${answer}`
    })
    .join('\n\n')
}

export function formatCodexQuestionReplyBlocks(blocks: NativeChatBlock[]): NativeChatBlock[] {
  let changed = false
  const next = blocks.map((block) => {
    if (block.type !== 'text') {
      return block
    }
    const text = formatCodexQuestionReplyText(block.text)
    if (text === block.text) {
      return block
    }
    changed = true
    return { ...block, text }
  })
  return changed ? next : blocks
}
