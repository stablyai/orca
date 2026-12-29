import type { AgentJournalFreeTextInput } from '../../../agent-session/journal/agent-session-journal-types'
import type { AskQuestion } from './native-chat-ask-types'

// How a stepped question card picks, labels and confirms; desktop and mobile draw it differently.

/** A Needs you item's non-last single choice moves to the next question on this device only.
 *  It never means submit: the last question, multi-select, Other…, and a preview stay for an
 *  explicit Next or Send, so a stray tap cannot send (#51740, #91085). */
export function askSingleSelectAdvancesLocally({
  questionCount,
  index,
  multiSelect,
  showsPreviews,
  optionIndex,
  otherIndex,
  alreadyChosen
}: {
  questionCount: number
  index: number
  multiSelect: boolean
  showsPreviews: boolean
  optionIndex: number
  /** The free-text row. Choosing it must leave the field editable. */
  otherIndex: number
  alreadyChosen: boolean
}): boolean {
  return (
    questionCount > 1 &&
    index >= 0 &&
    index < questionCount - 1 &&
    !multiSelect &&
    !showsPreviews &&
    !alreadyChosen &&
    optionIndex !== otherIndex &&
    optionIndex >= 0
  )
}

/** A single-select whose pick reveals a preview: picking only selects, and the user confirms. */
export function askQuestionShowsPreviews(
  question: { multiSelect: boolean; options: readonly { preview?: string }[] } | undefined
): boolean {
  return question !== undefined && !question.multiSelect && question.options.some((o) => o.preview)
}

/** Multi-select keeps picks in option order so the answer reads as the options do. `keepChosen`:
 * picking the chosen option again keeps it, as a preview question's pick does. */
export function toggleAskOption(
  picked: readonly number[],
  optionIndex: number,
  multiSelect: boolean,
  keepChosen = false
): number[] {
  if (picked.includes(optionIndex)) {
    return keepChosen ? [...picked] : picked.filter((index) => index !== optionIndex)
  }
  return multiSelect ? [...picked, optionIndex].sort((a, b) => a - b) : [optionIndex]
}

/** Free text is kept verbatim only where the provider accepts an empty or spaced answer. */
export function askTypedText(raw: string, input: AgentJournalFreeTextInput | undefined): string {
  return input?.allowEmpty ? raw : raw.trim()
}

/** A typing-only question whose provider takes an empty answer counts as answered. */
export function askAcceptsEmptyAnswer(
  question: AskQuestion | undefined,
  input: AgentJournalFreeTextInput | undefined
): boolean {
  return input?.allowEmpty === true && question?.options.length === 0
}

/** Proceed advances, or submits on the last question; an empty final Skip dismisses, while empty Enter keeps the prompt.
 * A required question still unanswered (`waitsForAnswer`) stays put, unless nothing at all is answered on the last step. */
export function askConfirmAction(args: {
  isLast: boolean
  anyAnswered: boolean
  fromKeyboard?: boolean
  waitsForAnswer?: boolean
}): 'proceed' | 'cancel' | 'stay' {
  if (args.waitsForAnswer && (!args.isLast || args.anyAnswered)) {
    return 'stay'
  }
  if (!args.isLast || args.anyAnswered) {
    return 'proceed'
  }
  return args.fromKeyboard ? 'stay' : 'cancel'
}

/** Where a submit goes instead of sending: the first required question left unanswered, or -1. */
export function askUnansweredRequired(
  questions: readonly Pick<AskQuestion, 'required'>[],
  answered: (index: number) => boolean
): number {
  return questions.findIndex((question, index) => question.required === true && !answered(index))
}

/** The last step says Submit whenever any answer will be sent, even if its own question was skipped;
 * it says Next when its press returns to an earlier required question instead (`returnsToRequired`). */
export function askConfirmLabel(
  currentAnswered: boolean,
  isLast: boolean,
  anyAnswered: boolean,
  returnsToRequired = false
): 'submit' | 'next' | 'skip' {
  if (isLast) {
    return anyAnswered ? (returnsToRequired ? 'next' : 'submit') : 'skip'
  }
  return currentAnswered ? 'next' : 'skip'
}
