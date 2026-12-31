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
      return `${quote}\n\n${closeOpenCodeFence(answer)}`
    })
    .join('\n\n')
}

function closeOpenCodeFence(text: string): string {
  let open: { char: string; length: number; closePrefix: string } | null = null
  for (const line of text.split(/\r\n|\n|\r/)) {
    const match = /^((?: {0,3}(?:> ?|(?:[-+*]|\d{1,9}[.)])\s+))* *)(`{3,}|~{3,})(.*)$/.exec(line)
    if (!match) {
      continue
    }
    const marker = match[2]!
    const char = marker[0]!
    const length = marker.length
    if (!open) {
      if (char === '`' && match[3]!.includes('`')) {
        continue
      }
      open = {
        char,
        length,
        closePrefix: match[1]!.replace(/[^\s>]/g, ' ')
      }
    } else if (char === open.char && length >= open.length && match[3]!.trim() === '') {
      open = null
    }
  }
  if (!open) {
    return text
  }
  const fence = `${open.closePrefix}${open.char.repeat(open.length)}`
  return `${text}${text.endsWith('\n') ? '' : '\n'}${fence}`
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
