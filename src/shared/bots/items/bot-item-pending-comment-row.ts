import type * as React from 'react'
import type { BotItemActivityEntry } from './bot-item-activity'
import {
  canRetryBotItemPendingComment,
  type BotItemPendingComment
} from './bot-item-pending-comments'
import { botItemPendingWordsBesideAnswers } from './bot-item-sent-answers'
import { isBotItemSentComment, type BotItemSentAnswers } from './use-bot-item-question-steps'

export type BotItemPendingCommentNotice =
  | { kind: 'uploading' }
  | { kind: 'sending'; showAt: number }
  | { kind: 'failure'; canRetry: boolean; uploadFailed?: true; uploadFailureReason?: 'stalled' }

export const SENDING_CUE_DELAY_MS = 1000

export function botItemPendingCommentNotice(
  entry: BotItemPendingComment
): BotItemPendingCommentNotice | null {
  if (entry.failed) {
    return {
      kind: 'failure',
      canRetry: canRetryBotItemPendingComment(entry),
      ...(entry.uploadState === 'failed' ? { uploadFailed: true as const } : {}),
      ...(entry.uploadFailureReason ? { uploadFailureReason: entry.uploadFailureReason } : {})
    }
  }
  if (entry.uploadState === 'uploading') {
    return { kind: 'uploading' }
  }
  return entry.eventId === null
    ? { kind: 'sending', showAt: (entry.retriedAt ?? entry.event.at) + SENDING_CUE_DELAY_MS }
    : null
}

export function createBotItemSendingCueHook({
  useEffect,
  useState
}: Pick<typeof React, 'useEffect' | 'useState'>) {
  // The caller keys the note by its deadline so a new attempt starts its own timer.
  return function useBotItemSendingCue(showAt: number): boolean {
    const [shown, setShown] = useState(() => Date.now() >= showAt)
    useEffect(() => {
      if (shown) {
        return
      }
      const timer = setTimeout(() => setShown(true), showAt - Date.now())
      return () => clearTimeout(timer)
    }, [showAt, shown])
    return shown
  }
}

const COMMENT_WAIT_HOLD_MS = 1000

export function createBotItemCommentWaitHoldHook({
  useEffect,
  useState
}: Pick<typeof React, 'useEffect' | 'useState'>) {
  /** Keeps the line a second after it ends: between two replies a chat has nothing to say for a moment. */
  return function useBotItemCommentWaitHold(text: string | null): string | null {
    const [held, setHeld] = useState(text)
    if (text !== null && text !== held) {
      setHeld(text)
    }
    useEffect(() => {
      if (text !== null || held === null) {
        return
      }
      const timer = setTimeout(() => setHeld(null), COMMENT_WAIT_HOLD_MS)
      return () => clearTimeout(timer)
    }, [text, held])
    return text ?? held
  }
}

function pendingAnswersOnLines(
  intent: BotItemPendingComment['intent'],
  entries: readonly BotItemActivityEntry[],
  shownAnswers: ReadonlyMap<string, readonly (string | null)[]> | null | undefined
): boolean {
  if (!intent) {
    return false
  }
  const shown = shownAnswers?.get(intent.askId)
  const ask = entries.find((entry) => entry.kind === 'comment' && entry.event.id === intent.askId)
  return !!(
    shown &&
    ask?.kind === 'comment' &&
    ask.answers &&
    intent.answers.every(
      (words, index) =>
        !words ||
        (shown[index] === words &&
          (!ask.answers?.[index] || (intent.shape.decisions.length > 1 && ask.byOrder?.[index])))
    )
  )
}

type PendingAnswerLines =
  | {
      entries: readonly BotItemActivityEntry[]
      shownAnswers: ReadonlyMap<string, readonly (string | null)[]> | null | undefined
    }
  | { sent: BotItemSentAnswers | null | undefined }

export function botItemPendingCommentRow(entry: BotItemPendingComment, lines: PendingAnswerLines) {
  const onLines =
    'sent' in lines
      ? isBotItemSentComment(entry, lines.sent)
      : pendingAnswersOnLines(entry.intent, lines.entries, lines.shownAnswers)
  const beside = onLines ? botItemPendingWordsBesideAnswers(entry) : null
  return {
    entry: { event: entry.event, waiting: false, ...(beside === null ? {} : { beside }) },
    notice: botItemPendingCommentNotice(entry)
  }
}
