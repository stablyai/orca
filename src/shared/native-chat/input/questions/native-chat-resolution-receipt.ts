import type {
  AgentJournalApprovalItem,
  AgentJournalQuestionItem,
  AgentJournalPromptOption,
  AgentJournalResolution
} from '../../../agent-session/journal/agent-session-journal-types'
import {
  agentSessionPromptQuestions,
  isAgentSessionQuestionAnswered,
  legacyAgentSessionQuestionAnswers
} from '../../../agent-session/requests/prompts/agent-session-question-answer'
import type { NativeChatAskRowSubject } from './native-chat-ask-row'
import { nativeChatQuestionOptionLabel } from './native-chat-question-option-label'
import {
  approvalJournalOptionLabel,
  type NativeChatApprovalJournalSay
} from '../approvals/native-chat-approval-journal-copy'
import { sayNativeChatApprovalEnglish } from '../native-chat-interactive-prompt'

/** Desktop's fallbacks for its translations; the phone's words. */
export const NATIVE_CHAT_RECEIPT_COPY = {
  emptyAnswer: 'Empty answer',
  unavailable: 'Selected answer unavailable',
  resolved: 'Resolved',
  cancelled: 'Cancelled',
  resolver: 'Answered on {{device}}',
  cancelledBy: 'Cancelled on {{device}}'
} as const

export function isNativeChatLocalResolver(resolvedBy: string): boolean {
  return resolvedBy === 'desktop-renderer' || resolvedBy.startsWith('trusted-local:')
}

export function nativeChatReceiptDevice(
  resolution: AgentJournalResolution,
  labels: { current: string; computer: string; unknown: string }
): string {
  const device = resolution.resolvedByDevice
  if (device?.kind === 'current') {
    return labels.current
  }
  if (device?.kind === 'named' && typeof device.name === 'string' && device.name.trim()) {
    return device.name
  }
  return resolution.resolvedBy && isNativeChatLocalResolver(resolution.resolvedBy)
    ? labels.computer
    : labels.unknown
}

export type NativeChatResolvedPrompt = AgentJournalApprovalItem | AgentJournalQuestionItem
/** `answer` is '' for an explicitly empty text answer and null when the answer cannot be read. */
export type NativeChatReceiptAnswer = {
  key: string
  question: string | null
  answer: string | null
  attachments?: string[]
  choices?: {
    options: readonly AgentJournalPromptOption[]
    selectedIds: readonly string[]
    skipped: boolean
  }
}

export function nativeChatReceiptAnswers(
  body: NativeChatResolvedPrompt,
  say: NativeChatApprovalJournalSay = sayNativeChatApprovalEnglish,
  expanded = false
): NativeChatReceiptAnswer[] {
  if (body.resolution.state !== 'resolved') {
    return []
  }
  const selected = body.resolution.selectedOptionId
  if (body.kind === 'question') {
    // Rows written before hosts recorded structured answers carry only the packed form.
    const answers =
      body.resolution.answers ??
      (selected ? legacyAgentSessionQuestionAnswers(body, selected) : null)
    return agentSessionPromptQuestions(body).flatMap((question) => {
      const answer = answers?.find((entry) => entry.questionId === question.id)
      // Keep skipped steps out of the summary, but show their alternatives on review.
      const skipped = !!answer && !isAgentSessionQuestionAnswered(question, answer)
      if (skipped && !expanded) {
        return []
      }
      const labels = answer?.optionIds.map((id) => {
        const label = question.options.find((option) => option.id === id)?.label
        // The card showed "(Recommended)" as a tag; the receipt says only what was picked.
        return label === undefined ? undefined : nativeChatQuestionOptionLabel(label).shown
      })
      const valid = labels?.every((label) => label !== undefined)
      const parts = [...(labels ?? []), ...(answer?.other?.trim() ? [answer.other] : [])]
      const attachments = answer?.attachments ?? []
      return {
        key: question.id,
        question: body.questions ? question.question : null,
        answer: !valid
          ? null
          : parts.length > 0
            ? parts.join(' · ')
            : answer?.other !== undefined || attachments.length > 0
              ? ''
              : null,
        ...(expanded
          ? {
              choices: { options: question.options, selectedIds: answer?.optionIds ?? [], skipped }
            }
          : {}),
        ...(attachments.length > 0 ? { attachments } : {})
      }
    })
  }
  const option = body.options.find((option) => option.id === selected)
  const label = option ? approvalJournalOptionLabel(option, say) : null
  const { feedback } = body.resolution
  const answer = label !== null && feedback ? `${label} · ${feedback}` : label
  return [{ key: 'answer', question: null, answer }]
}

/** Null for an approval, which shows its title instead. */
export function nativeChatReceiptSubject(
  body: NativeChatResolvedPrompt
): NativeChatAskRowSubject | null {
  if (body.kind !== 'question') {
    return null
  }
  if (body.questions && body.questions.length > 1) {
    return { kind: 'questions', questions: body.questions.map((entry) => entry.question) }
  }
  // After resolution keep a lone multi-select's own heading (an ACP form message, or an older Claude journal's grouped label) so the question shows above its answer.
  return {
    kind: 'question',
    text:
      body.resolution.state !== 'pending' &&
      body.questions?.length === 1 &&
      body.questions[0]?.question !== body.question
        ? body.question
        : (body.questions?.[0]?.question ?? body.question)
  }
}

/** The question line above an answer, or null where the ask row already says it. */
export function nativeChatReceiptAnswerHeading(
  subject: NativeChatAskRowSubject | null,
  answer: NativeChatReceiptAnswer
): string | null {
  return answer.question && !(subject?.kind === 'question' && answer.question === subject.text)
    ? answer.question
    : null
}
