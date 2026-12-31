import { parseJsonOrNull } from '../../json/parse-json-or-null'
import type { NativeChatBlock } from '../native-chat-types'

const REPLY_OPEN = '<send_user_message_question_reply>'
const REPLY_CLOSE = '</send_user_message_question_reply>'

/** Turn Codex's tagged question-answer payload into quote/answer markdown; malformed text stays untouched. */
export function formatCodexQuestionReplyText(text: string): string {
  const body = text.trim()
  if (!body.startsWith(REPLY_OPEN) || !body.endsWith(REPLY_CLOSE)) {
    return text
  }
  const parsed = parseJsonOrNull(body.slice(REPLY_OPEN.length, -REPLY_CLOSE.length))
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

// The first lookahead branch keeps a long run of backticks from backtracking quadratically.
const FENCE_OPEN = /^( {0,3}(?:> {0,4}|(?:[-+*]|\d{1,9}[.)]) {1,4})*)(`{3,}(?!`|.*`)|~{3,})/
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/

/** Only a top-level fence needs closing: one in a list or quote ends there, at the next question. */
function closeOpenCodeFence(text: string): string {
  let open: { prefix: string; fence: string; nested: boolean } | null = null
  for (const line of text.split(/\r\n|\n|\r/)) {
    if (open?.nested && leavesContainer(line, open.prefix)) {
      open = null
    }
    if (open) {
      const close = FENCE_CLOSE.exec(open.nested ? line.replace(/^[ >]+/, '') : line)
      if (close?.[1]?.startsWith(open.fence)) {
        open = null
      }
      continue
    }
    const [, prefix, fence] = FENCE_OPEN.exec(line) ?? []
    if (prefix !== undefined && fence !== undefined) {
      open = { prefix, fence, nested: prefix.trim() !== '' }
    }
  }
  if (!open || open.nested) {
    return text
  }
  return `${text}${text.endsWith('\n') ? '' : '\n'}${open.prefix}${open.fence}`
}

function leavesContainer(line: string, prefix: string): boolean {
  if (prefix.includes('>')) {
    return !line.trimStart().startsWith('>')
  }
  return line.trim() !== '' && line.search(/\S/) < prefix.length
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
