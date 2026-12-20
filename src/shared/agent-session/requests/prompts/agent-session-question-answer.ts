import type {
  AgentJournalQuestion,
  AgentJournalQuestionItem
} from '../../journal/agent-session-journal-types'
import { isAgentInlineImagePath } from '../../../native-chat/input/composer/agent-inline-image-types'
import { nativeChatQuestionOptionLabel } from '../../../native-chat/input/questions/native-chat-question-option-label'

const GROUP_ANSWER_PREFIX = 'question-group:'

/** A single-question item has no question list; the client and host must agree on its id. */
const SINGLE_QUESTION_ID = 'q1'

/** Longest option id a host takes, which also bounds an answer packed into one. */
export const AGENT_SESSION_RESPONSE_OPTION_ID_MAX_LENGTH = 1024

/** Largest typed answer to one question, in UTF-8 bytes. */
export const AGENT_SESSION_QUESTION_ANSWER_MAX_BYTES = 64 * 1024

export const AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS = 10

export type AgentSessionQuestionAnswer = {
  questionId: string
  optionIds: string[]
  other?: string
  /** Absolute paths on the host; they ride the typed-answer channel, so only a typed-answer question takes them. */
  attachments?: string[]
}

/** What a client chose on a prompt: a decision id for an approval, per-question answers for a question. */
export type AgentSessionPromptResponse =
  | { kind: 'option'; optionId: string; feedback?: string }
  | { kind: 'answers'; answers: AgentSessionQuestionAnswer[] }

/** The questions an item asks: its grouped list, or the item itself as one question. */
export function agentSessionPromptQuestions(
  body: Pick<
    AgentJournalQuestionItem,
    'question' | 'options' | 'questions' | 'freeTextQuestionId' | 'freeTextInput'
  >
): AgentJournalQuestion[] {
  if (body.questions) {
    return body.questions
  }
  return [
    {
      id: body.freeTextQuestionId ?? SINGLE_QUESTION_ID,
      question: body.question,
      options: body.options,
      multiSelect: false,
      ...(body.freeTextQuestionId ? { freeTextQuestionId: body.freeTextQuestionId } : {}),
      ...(body.freeTextInput ? { freeTextInput: body.freeTextInput } : {})
    }
  ]
}

function encodeLegacyFreeTextAnswer(questionId: string, answer: string): string {
  return `${encodeURIComponent(questionId)}:${encodeURIComponent(answer)}`
}

function decodeLegacyFreeTextAnswer(
  optionId: string
): { questionId: string; answer: string } | null {
  const separator = optionId.indexOf(':')
  if (separator <= 0) {
    return null
  }
  try {
    return {
      questionId: decodeURIComponent(optionId.slice(0, separator)),
      answer: decodeURIComponent(optionId.slice(separator + 1))
    }
  } catch {
    return null
  }
}

/** Pack into optionId for older hosts' answers and older clients' receipts. */
export function legacyAgentSessionSelectedOptionId(
  body: Pick<AgentJournalQuestionItem, 'questions' | 'freeTextInput'>,
  answers: readonly AgentSessionQuestionAnswer[]
): string | null {
  if (body.questions) {
    return encodeAgentSessionQuestionAnswers(answers)
  }
  const [answer] = answers
  if (!answer || answers.length !== 1) {
    return null
  }
  const other = body.freeTextInput?.allowEmpty ? answer.other : answer.other?.trim()
  return (
    answer.optionIds[0] ??
    (other !== undefined && (other.length > 0 || body.freeTextInput?.allowEmpty)
      ? encodeLegacyFreeTextAnswer(answer.questionId, other)
      : null)
  )
}

/** Reads an answer an older client packed into `optionId`. */
export function legacyAgentSessionQuestionAnswers(
  body: Pick<
    AgentJournalQuestionItem,
    'question' | 'options' | 'questions' | 'freeTextQuestionId' | 'freeTextInput'
  >,
  optionId: string
): AgentSessionQuestionAnswer[] | null {
  const grouped = body.questions ? decodeAgentSessionQuestionAnswers(optionId) : null
  if (grouped) {
    return grouped
  }
  const questions = agentSessionPromptQuestions(body)
  const questionId = questions.length === 1 ? questions[0]!.id : null
  if (!questionId) {
    return null
  }
  if (body.options.some((option) => option.id === optionId)) {
    return [{ questionId, optionIds: [optionId] }]
  }
  const freeText = decodeLegacyFreeTextAnswer(optionId)
  return body.freeTextQuestionId &&
    freeText?.questionId === body.freeTextQuestionId &&
    (freeText.answer.trim().length > 0 || body.freeTextInput?.allowEmpty === true)
    ? [{ questionId, optionIds: [], other: freeText.answer }]
    : null
}

export function encodeAgentSessionQuestionAnswers(
  answers: readonly AgentSessionQuestionAnswer[]
): string {
  // RPC already JSON-frames this value; escaping `%` alone preserves decodeURIComponent readers.
  return `${GROUP_ANSWER_PREFIX}${JSON.stringify(answers).replaceAll('%', '%25')}`
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

export function decodeAgentSessionQuestionAnswers(
  encoded: string
): AgentSessionQuestionAnswer[] | null {
  if (!encoded.startsWith(GROUP_ANSWER_PREFIX)) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(
      decodeURIComponent(encoded.slice(GROUP_ANSWER_PREFIX.length))
    )
    if (!Array.isArray(parsed)) {
      return null
    }
    const answers = parsed.flatMap((value): AgentSessionQuestionAnswer[] => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return []
      }
      const record = value as Record<string, unknown>
      if (
        typeof record.questionId !== 'string' ||
        !Array.isArray(record.optionIds) ||
        !record.optionIds.every((optionId) => typeof optionId === 'string') ||
        (record.other !== undefined && typeof record.other !== 'string') ||
        (record.attachments !== undefined && !isStringList(record.attachments))
      ) {
        return []
      }
      return [
        {
          questionId: record.questionId,
          optionIds: record.optionIds,
          ...(typeof record.other === 'string' ? { other: record.other } : {}),
          ...(isStringList(record.attachments) && record.attachments.length > 0
            ? { attachments: record.attachments }
            : {})
        }
      ]
    })
    return answers.length === parsed.length ? answers : null
  } catch {
    return null
  }
}

/** Whether an answer entry carries a choice, typed text or a file; an empty entry is a skipped question. */
export function isAgentSessionQuestionAnswered(
  question: Pick<AgentJournalQuestion, 'freeTextInput'>,
  answer: AgentSessionQuestionAnswer
): boolean {
  return (
    answer.optionIds.length > 0 ||
    (answer.attachments?.length ?? 0) > 0 ||
    (answer.other !== undefined &&
      (question.freeTextInput?.allowEmpty === true || answer.other.trim().length > 0))
  )
}

/** One entry per question; a skippable question may be left empty as long as one is answered. */
export function isValidAgentSessionQuestionAnswers(
  questions: readonly AgentJournalQuestion[],
  answers: readonly AgentSessionQuestionAnswer[]
): boolean {
  if (answers.length !== questions.length) {
    return false
  }
  const byId = new Map(answers.map((answer) => [answer.questionId, answer]))
  if (byId.size !== answers.length) {
    return false
  }
  const shaped = questions.every((question) => {
    const answer = byId.get(question.id)
    if (!answer) {
      return false
    }
    const offered = new Set(question.options.map((option) => option.id))
    if (answer.optionIds.some((optionId) => !offered.has(optionId))) {
      return false
    }
    const hasOther =
      answer.other !== undefined &&
      (question.freeTextInput?.allowEmpty === true || answer.other.trim().length > 0)
    const attachments = answer.attachments?.length ?? 0
    if ((hasOther || attachments > 0) && !question.freeTextQuestionId) {
      return false
    }
    if (
      attachments > 0 &&
      (question.freeTextInput?.typedValue ||
        attachments > AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS ||
        new Set(answer.attachments).size !== attachments)
    ) {
      return false
    }
    // Files alone stand in for the typed answer; beside a pick or text they add to it.
    const answerCount = answer.optionIds.length + (hasOther || attachments > 0 ? 1 : 0)
    if (answerCount === 0) {
      return question.skippable === true
    }
    // A single pick may carry a note beside it; each host delivers the two the way it can.
    return (
      question.multiSelect ||
      answerCount === 1 ||
      (answer.optionIds.length === 1 && (hasOther || attachments > 0) && answerCount <= 2)
    )
  })
  return (
    shaped &&
    questions.some((question) => isAgentSessionQuestionAnswered(question, byId.get(question.id)!))
  )
}

export function isAgentSessionPickWithNote(
  question: Pick<AgentJournalQuestion, 'multiSelect'> | undefined,
  answer: AgentSessionQuestionAnswer
): boolean {
  return !question?.multiSelect && answer.optionIds.length > 0 && Boolean(answer.other?.trim())
}

/** The shape every host takes: a single pick and its note as one typed answer. */
export function foldAgentSessionPickIntoNote(
  questions: readonly AgentJournalQuestion[],
  answers: readonly AgentSessionQuestionAnswer[]
): AgentSessionQuestionAnswer[] {
  return answers.map((answer) => {
    const question = questions.find((entry) => entry.id === answer.questionId)
    if (!isAgentSessionPickWithNote(question, answer)) {
      return answer
    }
    const label = question?.options.find((option) => option.id === answer.optionIds[0])?.label
    const picked =
      label === undefined ? answer.optionIds[0] : nativeChatQuestionOptionLabel(label).shown
    return { ...answer, optionIds: [], other: `${picked}, ${answer.other}` }
  })
}

/** No provider's reply carries a file: each path joins the typed text, a single pick's label first.
 *  A pick with a note stays picked, and its files join the note. */
export function agentSessionProviderQuestionAnswers(
  questions: readonly AgentJournalQuestion[],
  answers: readonly AgentSessionQuestionAnswer[]
): AgentSessionQuestionAnswer[] {
  return answers.map(({ attachments, ...answer }) => {
    if (!attachments?.length) {
      return answer
    }
    const question = questions.find((entry) => entry.id === answer.questionId)
    const picked =
      question && !question.multiSelect && !isAgentSessionPickWithNote(question, answer)
        ? answer.optionIds.flatMap((id) => {
            const label = question.options.find((option) => option.id === id)?.label
            return label === undefined ? [] : [nativeChatQuestionOptionLabel(label).shown]
          })
        : []
    // Typed text goes as written: an editor's indentation is part of the answer.
    const typed = [...picked, ...(answer.other?.trim() ? [answer.other] : [])]
    return {
      questionId: answer.questionId,
      optionIds: picked.length > 0 ? [] : answer.optionIds,
      other: [
        ...typed,
        attachments
          .map(
            (path) =>
              `Attached ${isAgentInlineImagePath(path) ? 'image' : 'file'}: ${JSON.stringify(path)}`
          )
          .join('\n')
      ].join('\n\n')
    }
  })
}
