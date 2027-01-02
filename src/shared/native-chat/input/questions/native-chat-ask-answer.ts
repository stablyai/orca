// Deliver answers as pasted messages or Claude/Codex selector keystrokes.

import type { AgentJournalSubmission } from '../../../agent-session/journal/agent-session-journal-types'
import type { QueuedMessageCard } from '../../../agent-session/view/structured-agent-session-queued-cards'
import type { AskPrompt, AskQuestion } from './native-chat-ask-types'
import type { NativeChatMessage } from '../../native-chat-types'
import type { AsyncQuestionContributor } from '../native-chat-ask'

function isHumanSend(message: NativeChatMessage): boolean {
  return (
    message.role === 'user' &&
    message.from?.kind !== 'agent' &&
    !message.unsent &&
    !message.stoppedBeforeStart &&
    !message.awaitsRetry &&
    !message.sentWhileStopping
  )
}

/** Delivered human input only; notices and undelivered sends answer no question. */
export function isDeliveredNativeChatUserMessage(message: NativeChatMessage): boolean {
  return isHumanSend(message) && !message.queued && !message.pendingSend && !message.deliveryState
}

export function isPendingNativeChatUserMessage(message: NativeChatMessage): boolean {
  return (
    isHumanSend(message) &&
    (message.deliveryState === 'pending' ||
      ((message.journalPosition !== undefined ||
        (!message.deliveryState && !message.pendingSend)) &&
        (message.pendingSend !== undefined || message.queued === true)))
  )
}

export function quotedByQueuedAnswer(
  question: AskQuestion,
  queuedTexts: readonly string[]
): boolean {
  const quote = askAnswerQuote(question)
  return queuedTexts.some((text) => text.startsWith(quote) || text.includes(`\n\n${quote}`))
}

/** The person's steers the host still holds, read as the queue cards they stand for: a turn may
 *  run for minutes before it takes one in. */
export function heldSteerQueuedCards(
  messages: readonly NativeChatMessage[]
): Pick<QueuedMessageCard, 'messageId' | 'text' | 'hold'>[] {
  return messages.flatMap((message) =>
    message.steers && message.queuedMessageId && isPendingNativeChatUserMessage(message)
      ? [
          {
            messageId: message.queuedMessageId,
            text: message.blocks
              .flatMap((block) => (block.type === 'text' ? [block.text] : []))
              .join('\n'),
            hold: 'turn' as const
          }
        ]
      : []
  )
}

/** A handed-off queue answer keeps its questions held until delivery settles. */
export function withoutPendingQueuedAnswers(
  contributors: AsyncQuestionContributor[],
  message: NativeChatMessage
): AsyncQuestionContributor[] {
  if (!message.queuedMessageId || message.deliveryState !== 'pending') {
    return contributors
  }
  const text = message.blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('')
  if (!text.startsWith('> ') && !text.includes('\n\n> ')) {
    return contributors
  }
  const texts = [text]
  return contributors.filter(
    (contributor) =>
      !contributor.questions.some((question) => quotedByQueuedAnswer(question, texts))
  )
}

/** Option indices in display order plus free text (and a structured answer's host file paths). */
export type AskAnswerSelection = { indices: number[]; other?: string; attachments?: string[] }

/** raw is verbatim PTY input; text must pass through the caller’s paste sanitizer. */
export type AskAnswerKeyGroup = { raw: string } | { text: string }

function isAnswered(sel: AskAnswerSelection | undefined): boolean {
  return (sel?.indices.length ?? 0) > 0 || (sel?.other ?? '').trim().length > 0
}

function answerLabels(question: AskQuestion, sel: AskAnswerSelection | undefined): string[] {
  const labels = (sel?.indices ?? [])
    .map((i) => question.options[i]?.label ?? '')
    .filter((l) => l.length > 0)
  const other = (sel?.other ?? '').trim()
  return other ? [...labels, other] : labels
}

/** The quote a message reply opens each answered question with. */
function askAnswerQuote(question: AskQuestion): string {
  return `> ${question.question.replaceAll(/[\r\n]+/g, ' ')}\n\n`
}

/** Send options that mark an answer as the question card's reply: the journal keeps the mark,
 *  and the fold reads the work around it as one continuing turn instead of a steer. */
export const NATIVE_CHAT_ASK_ANSWER_SEND_OPTIONS = { askAnswer: true as const }

/** One answer line per question, including unanswered empty lines. Message replies quote answered questions as > question\n\nanswer, matching Codex clients. */
export function formatAskAnswer(prompt: AskPrompt, selections: AskAnswerSelection[]): string {
  if (prompt.replyAsMessage) {
    return prompt.questions
      .flatMap((q, i) => {
        const answer = answerLabels(q, selections[i]).join(', ')
        return answer ? [`${askAnswerQuote(q)}${answer}`] : []
      })
      .join('\n\n')
  }
  return prompt.questions.map((q, i) => answerLabels(q, selections[i]).join(', ')).join('\n')
}

// Claude commits the highlighted default on Enter; pasted labels do not select it (STA-1860).
// Use stable 1-based option numbers and right-arrow between tabs. Space navigation/Enter writes so rendering applies selection before commit; verified live.
const ASK_ENTER = '\r'
const ASK_NEXT_TAB = '\x1b[C'
const ASK_PREVIOUS_ROW = '\x1b[A'
const ASK_NEXT_ROW = '\x1b[B'
const ASK_NOTES = '\t'
const ASK_PREVIEW_NOTES = 'n'

/** Pace selector groups so each step renders before the next. Single-select digits commit/advance;
 * free text uses Type something + Enter; multi-select digits toggle before the next/Submit tab.
 * Preview picks focus a row, attach optional notes, then commit with Enter. Multi-question/lone
 * multi-select prompts end with Submit confirmation; tool caps keep all row numbers single-digit. */
export function buildAskAnswerKeys(
  prompt: AskPrompt,
  selections: AskAnswerSelection[]
): AskAnswerKeyGroup[] {
  const questions = prompt.questions
  const multiQuestion = questions.length > 1
  const groups: AskAnswerKeyGroup[] = []

  questions.forEach((q, qi) => {
    const sel = selections[qi]
    const other = (sel?.other ?? '').trim()
    const typeSomething = String(q.options.length + 1)

    if (q.hasPreviews && (other || (sel?.indices.length ?? 0) > 0)) {
      const index = sel?.indices[0]
      if (index === 0 && other && q.options.length > 1) {
        // Why: a note commits its row only once focus has moved, and row 1 starts focused.
        groups.push({ raw: '2' }, { raw: '1' })
      } else if (index !== undefined) {
        groups.push({ raw: String(index + 1) })
      }
      if (other) {
        groups.push({ raw: ASK_PREVIEW_NOTES }, { text: other })
      }
      groups.push({ raw: ASK_ENTER })
    } else if (q.multiSelect) {
      for (const i of sel?.indices ?? []) {
        groups.push({ raw: String(i + 1) })
      }
      if (other) {
        groups.push({ raw: typeSomething }, { text: other }, { raw: ASK_ENTER })
      }
      // Multi-select never auto-advances; move to the next question or final Submit tab.
      groups.push({ raw: ASK_NEXT_TAB })
    } else if (other) {
      // Route single-select answers containing free text through Type something as one string.
      groups.push(
        { raw: typeSomething },
        { text: answerLabels(q, sel).join(', ') },
        { raw: ASK_ENTER }
      )
    } else if ((sel?.indices.length ?? 0) > 0) {
      groups.push({ raw: String(sel!.indices[0]! + 1) })
    } else if (multiQuestion) {
      // Unanswered question in a multi-question prompt: step past it.
      groups.push({ raw: ASK_NEXT_TAB })
    }
  })

  const endsOnSubmitTab =
    multiQuestion || (questions.length === 1 && questions[0]!.multiSelect === true)
  if (endsOnSubmitTab && groups.length > 0) {
    groups.push({ raw: ASK_ENTER })
  }
  return groups
}

/** Codex commits on the final option digit; notes attach to the highlighted row. Start at row one, navigate without commit, Tab to notes, then Enter. */
export function buildCodexAskAnswerKeys(
  prompt: AskPrompt,
  selections: AskAnswerSelection[]
): AskAnswerKeyGroup[] {
  const groups: AskAnswerKeyGroup[] = []
  let hasUnanswered = false

  prompt.questions.forEach((question, questionIndex) => {
    const selection = selections[questionIndex]
    const selectedIndex = selection?.indices[0]
    const note = (selection?.other ?? '').trim()

    if (note) {
      const targetIndex = selectedIndex ?? question.options.length
      const rowCount = question.options.length + 1
      const nextSteps = targetIndex
      const previousSteps = rowCount - targetIndex
      const usePrevious = previousSteps < nextSteps
      const navigationKey = usePrevious ? ASK_PREVIOUS_ROW : ASK_NEXT_ROW
      const navigationSteps = usePrevious ? previousSteps : nextSteps
      for (let index = 0; index < navigationSteps; index += 1) {
        groups.push({ raw: navigationKey })
      }
      groups.push({ raw: ASK_NOTES }, { text: note }, { raw: ASK_ENTER })
      return
    }

    if (selectedIndex !== undefined) {
      groups.push({ raw: String(selectedIndex + 1) })
      return
    }

    hasUnanswered = true
    groups.push({ raw: '\x7f' })
    if (questionIndex < prompt.questions.length - 1) {
      groups.push({ raw: ASK_NEXT_TAB })
    } else {
      groups.push({ raw: ASK_ENTER })
    }
  })

  // Codex opens a confirmation after the last question when any were skipped;
  // Proceed is highlighted by default, so one Enter submits the partial answer.
  if (hasUnanswered) {
    groups.push({ raw: ASK_ENTER })
  }
  return groups
}

/** Whether any question in `selections` carries an answer worth submitting. */
export function hasAskAnswer(prompt: AskPrompt, selections: AskAnswerSelection[]): boolean {
  return prompt.questions.some((_, i) => isAnswered(selections[i]))
}

/** A sent answer, kept with its question until the agent may no longer get it. */
export type NativeChatAnswerOperation = {
  clientMessageId?: string
  inFlight: boolean
  /** Its send's reply never confirmed it, so the host may hold no record of it. */
  unconfirmed?: true
  /** Its card showed in the chat's queue: deleting that card withdraws it. */
  queued?: true
}

/** How a sent answer reports back: its message once created, and a send whose reply never came. */
export type NativeChatAnswerSendHooks = {
  onCreated: (id: string) => void
  onUnconfirmed: () => void
}

/** What the chat shows of its sent answers. */
export type NativeChatAnswerSource = {
  submissions: readonly AgentJournalSubmission[]
  queuedCards?: readonly Pick<QueuedMessageCard, 'messageId' | 'hold'>[]
  /** The agent's turn is still running, so an answer whose delivery is in doubt may reach it. */
  working: boolean
}

/** Only the host's card: a client's own sending card leaves before the host's card may show. */
export function nativeChatAnswerQueued(
  clientMessageId: string | undefined,
  queuedCards: NativeChatAnswerSource['queuedCards']
): boolean {
  return (
    clientMessageId !== undefined &&
    (queuedCards?.some((card) => card.messageId === clientMessageId && card.hold !== 'sending') ??
      false)
  )
}

// Queue handoff gives the answer a new submission ID before its transcript row catches up;
// snapshots order submissions oldest first, so the last linked row is the newest attempt.
function newestAnswerSubmission(
  clientMessageId: string,
  submissions: readonly AgentJournalSubmission[]
): AgentJournalSubmission | undefined {
  return submissions.findLast(
    (row) => row.clientMessageId === clientMessageId || row.queuedMessageId === clientMessageId
  )
}

// Only for a visible question. A queued reply still quoting it would hide it, but edits keep the ID.
export function nativeChatAnswerEditedAway(
  { clientMessageId, inFlight }: NativeChatAnswerOperation,
  queuedCards: NativeChatAnswerSource['queuedCards'],
  submissions: NativeChatAnswerSource['submissions']
): boolean {
  return (
    !inFlight &&
    clientMessageId !== undefined &&
    nativeChatAnswerQueued(clientMessageId, queuedCards) &&
    !newestAnswerSubmission(clientMessageId, submissions)
  )
}

/** The host's journal holds the answer, so its message row alone shows the delivery. A send's
 *  'recorded' reply is not enough: a held or queued one can still end with no submission. */
export function nativeChatAnswerRecorded(
  { clientMessageId }: NativeChatAnswerOperation,
  submissions: readonly AgentJournalSubmission[]
): boolean {
  const state =
    clientMessageId && newestAnswerSubmission(clientMessageId, submissions)?.dispatchState
  return state === 'pending' || state === 'accepted'
}

/** A sent answer gives its question back on a definite rejection, when its queued card is gone with
 *  no handoff (the person deleted it), or when its delivery is in doubt and the agent's turn is over.
 *  Until then the agent may still get it, and an acceptance can reach the view before its row. */
export function nativeChatAnswerGivenBack(
  operation: NativeChatAnswerOperation | null,
  source: NativeChatAnswerSource
): boolean {
  if (operation?.clientMessageId === undefined) {
    return false
  }
  const id = operation.clientMessageId
  // A synthetic missing-record row is `unknown`, so it is in doubt too.
  const submission = newestAnswerSubmission(id, source.submissions)
  if (submission) {
    return (
      submission.dispatchState === 'rejected' ||
      (submission.dispatchState === 'unknown' && !source.working)
    )
  }
  if (operation.queued) {
    return !nativeChatAnswerQueued(id, source.queuedCards)
  }
  return operation.unconfirmed === true && !source.working
}
