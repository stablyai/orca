import type * as React from 'react'
import type { BotItemActivityEntry } from './bot-item-activity'
import {
  canRetryBotItemPendingComment,
  type BotItemPendingComment
} from './bot-item-pending-comments'
import { botItemPendingWordsBesideAnswers } from './bot-item-sent-answers'
import { isBotItemSentComment, type BotItemSentAnswers } from './use-bot-item-question-steps'

export type BotItemPendingCommentNotice =
  | { kind: 'uploading'; retry?: true }
  | { kind: 'sending'; showAt: number; retry?: true }
  | { kind: 'failure'; canRetry: boolean; uploadFailed?: true; uploadFailureReason?: 'stalled' }

export const SENDING_CUE_DELAY_MS = 1000
/** Sooner than a first send: someone just pressed Retry and watches for an answer. */
export const RETRY_CUE_DELAY_MS = 200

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
  const retry = entry.retriedAt === undefined ? {} : { retry: true as const }
  if (entry.uploadState === 'uploading') {
    return { kind: 'uploading', ...retry }
  }
  if (entry.eventId !== null) {
    return null
  }
  const showAt =
    entry.retriedAt === undefined
      ? entry.event.at + SENDING_CUE_DELAY_MS
      : entry.retriedAt + RETRY_CUE_DELAY_MS
  return { kind: 'sending', showAt, ...retry }
}

/** A comment that failed, or is being retried, shows no time: with one it reads as posted. */
export function isBotItemCommentUnsent(
  notice: BotItemPendingCommentNotice | null | undefined
): boolean {
  return notice?.kind === 'failure' || notice?.retry === true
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
