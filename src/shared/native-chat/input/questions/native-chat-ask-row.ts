// Shared desktop i18n fallbacks and direct mobile copy keep pending-question rows consistent.

import { isAskUserQuestionTool } from '../../../agent-status/lifecycle/agent-question-answered-intent'
import { CODEX_ASYNC_QUESTION_TOOL } from './codex-async-question-input'
import { OMP_ASK_TOOL } from './omp-ask-form-input'
import { parseAskFromToolInput } from '../native-chat-ask'
import { askAnswerQuote } from './native-chat-ask-answer'
import {
  isTextBlock,
  isToolCallBlock,
  isToolResultBlock,
  type NativeChatBlock
} from '../../native-chat-types'
import { pairToolBlocks } from '../../tools/native-chat-tool-pairs'

export const NATIVE_CHAT_ASK_ROW_COPY = {
  awaiting: 'Awaiting user input:',
  awaitingUnnamed: 'Awaiting user input',
  asked: 'Asked:',
  questionCount: '{{value0}} questions'
} as const

/** One subject per whole prompt; grouped prompts show their count rather than only the first question. */
export type NativeChatAskRowSubject =
  | { kind: 'question'; text: string }
  | { kind: 'questions'; questions: string[] }

export function isNativeChatAskCall(block: NativeChatBlock): boolean {
  return (
    isToolCallBlock(block) &&
    block.state !== 'failed' &&
    (isAskUserQuestionTool(block.name) ||
      block.name === CODEX_ASYNC_QUESTION_TOOL ||
      // OMP's tool has a generic name, so it counts only when its input reads as questions.
      (block.name === OMP_ASK_TOOL && parseAskFromToolInput(block.name, block.input) !== null))
  )
}

/** Codex writes a question it asks without waiting as the message's own text, so its call adds nothing
 *  to draw. Any other text beside the call (a reply it was folded under) leaves the call in place, as
 *  does a result of its own, which would be left without its call. */
export function isAskWrittenInProse(
  block: NativeChatBlock,
  blocks: readonly NativeChatBlock[]
): boolean {
  if (
    !isToolCallBlock(block) ||
    block.name !== CODEX_ASYNC_QUESTION_TOOL ||
    block.state === 'failed'
  ) {
    return false
  }
  const questions = askCallQuestions(block)
  return (
    questions.length > 0 &&
    !blocks.some((other) => isToolResultBlock(other) && other.callId === block.callId) &&
    blocks.some(
      (words) => isTextBlock(words) && questions.every((question) => words.text.includes(question))
    )
  )
}

/** Remove each summarized call together with its FIFO result, preserving failed calls. */
export function nativeChatAskRunBlocks(blocks: NativeChatBlock[]): {
  asks: NativeChatBlock[]
  unansweredAsks: NativeChatBlock[]
  work: NativeChatBlock[]
} {
  if (!blocks.some(isNativeChatAskCall)) {
    return { asks: [], unansweredAsks: [], work: blocks }
  }
  const removed = new Set<NativeChatBlock>()
  const asks: NativeChatBlock[] = []
  const unansweredAsks: NativeChatBlock[] = []
  for (const { call, result } of pairToolBlocks(blocks)) {
    if (!call || !isNativeChatAskCall(call) || result?.isError) {
      continue
    }
    asks.push(call)
    if (!result) {
      unansweredAsks.push(call)
    }
    removed.add(call)
    if (result) {
      removed.add(result)
    }
  }
  return {
    asks,
    unansweredAsks,
    work: removed.size ? blocks.filter((block) => !removed.has(block)) : blocks
  }
}

/** Tool identity alone signals a pending question; unreadable input must not restore the raw tool row. */
export function hasNativeChatAskCall(blocks: readonly NativeChatBlock[]): boolean {
  return blocks.some(isNativeChatAskCall)
}

function askCallQuestions(block: NativeChatBlock): string[] {
  if (!isToolCallBlock(block)) {
    return []
  }
  const prompt = parseAskFromToolInput(block.name, block.input)
  return prompt
    ? prompt.questions.map((question) => question.question.trim()).filter((text) => text.length > 0)
    : []
}

/** Each part a card's message reply can hold when the person picks one of these questions' options. */
export function asyncAskOptionReplies(blocks: readonly NativeChatBlock[]): string[] {
  return blocks.flatMap((block) =>
    isToolCallBlock(block) && block.name === CODEX_ASYNC_QUESTION_TOOL
      ? (parseAskFromToolInput(block.name, block.input)?.questions.flatMap((question) =>
          question.options.map(({ label }) => `${askAnswerQuote(question)}${label}\n\n`)
        ) ?? [])
      : []
  )
}

/** Aggregate question activity across calls (Codex emits one per question). Null means use the row label alone. */
export function nativeChatAskRunSubject(
  blocks: readonly NativeChatBlock[]
): NativeChatAskRowSubject | null {
  const questions = blocks.filter(isNativeChatAskCall).flatMap(askCallQuestions)
  if (questions.length === 0) {
    return null
  }
  if (questions.length > 1) {
    return { kind: 'questions', questions }
  }
  const text = questions[0]
  return text ? { kind: 'question', text } : null
}
