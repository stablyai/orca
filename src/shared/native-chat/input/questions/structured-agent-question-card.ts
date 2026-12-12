import type {
  AgentJournalFreeTextInput,
  AgentJournalQuestion
} from '../../../agent-session/journal/agent-session-journal-types'
import {
  isAgentSessionQuestionAnswered,
  type AgentSessionQuestionAnswer
} from '../../../agent-session/requests/prompts/agent-session-question-answer'
import type { AskAnswerSelection } from './native-chat-ask-answer'
import type { AskPrompt } from './native-chat-ask-types'
import { askTypedText } from './native-chat-ask-card-rules'
import { nativeChatQuestionOptionLabel } from './native-chat-question-option-label'

/** A structured prompt drawn with the same stepped card as a terminal ask. */
type StructuredQuestionCard = {
  prompt: AskPrompt
  allowOther: boolean[]
  freeTextInputs: (AgentJournalFreeTextInput | undefined)[]
}

export function structuredQuestionCard(
  questions: readonly AgentJournalQuestion[]
): StructuredQuestionCard {
  return {
    prompt: {
      questions: questions.map((question) => ({
        question: question.question,
        ...(question.header ? { header: question.header } : {}),
        multiSelect: question.multiSelect,
        options: question.options.map((option) => ({
          label: option.label,
          ...(option.description ? { description: option.description } : {}),
          ...(option.preview ? { preview: option.preview } : {})
        })),
        ...(question.skippable ? {} : { required: true as const })
      }))
    },
    allowOther: questions.map((question) => Boolean(question.freeTextQuestionId)),
    freeTextInputs: questions.map((question) => question.freeTextInput)
  }
}

/** One entry per question, a skipped one left empty; null when nothing was answered. */
export function structuredQuestionAnswers(
  questions: readonly AgentJournalQuestion[],
  selections: readonly AskAnswerSelection[]
): AgentSessionQuestionAnswer[] | null {
  const answers = questions.map((question, index) => {
    const selection = selections[index]
    const other =
      selection?.other === undefined
        ? undefined
        : askTypedText(selection.other, question.freeTextInput)
    const picks = (selection?.indices ?? []).flatMap(
      (optionIndex) => question.options[optionIndex] ?? []
    )
    // Hosts refuse a single-select pick beside typed text, so both travel as one typed answer.
    const combined = !question.multiSelect && other && picks.length > 0
    return {
      questionId: question.id,
      optionIds: combined ? [] : picks.flatMap((option) => (option.id ? [option.id] : [])),
      ...(combined
        ? {
            other: [
              ...picks.map((option) => {
                // Same `label — description` a plain pick sends, so the note doesn't hide what the pick meant.
                const label = nativeChatQuestionOptionLabel(option.label).shown
                // The note follows after a comma, so a closing period would read as "changes., but".
                const detail = option.description?.trim().replace(/[.。]$/, '')
                return detail ? `${label} — ${detail}` : label
              }),
              other
            ].join(', ')
          }
        : other !== undefined && (other.length > 0 || question.freeTextInput?.allowEmpty)
          ? { other }
          : {}),
      ...(selection?.attachments?.length ? { attachments: selection.attachments } : {})
    }
  })
  return answers.some((answer, index) => isAgentSessionQuestionAnswered(questions[index]!, answer))
    ? answers
    : null
}
