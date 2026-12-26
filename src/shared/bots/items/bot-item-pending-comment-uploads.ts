// Per-entry staged attachment upload lifecycle and shared types for pending bot item comments.
import type { BotChatPerson } from '../chat-tree/bot-chat-tree'
import type { BotItemQuestionShape } from './bot-item-ask'
import type { BotItemCommentSkill, BotItemEvent } from './bot-items'

export const BOT_ITEM_UPLOAD_STALL_TIMEOUT_MS = 30_000

export type BotItemPendingIntent = {
  askId: string
  shape: BotItemQuestionShape
  answers: readonly (string | null)[]
  rideAlongText?: string
}

export type BotItemPendingComment = {
  event: BotItemEvent
  paths: readonly string[]
  after: number
  eventId: string | null
  requestId: string | null
  questionId: string | null
  origin?: string
  plain: boolean
  skills?: readonly BotItemCommentSkill[]
  skipped?: readonly number[]
  intent?: BotItemPendingIntent
  originalText?: string
  rewrittenTextPaths?: Readonly<Record<string, string>>
  retriedAt?: number
  failed: boolean
  uploadState?: 'uploading' | 'failed'
  uploadFailureReason?: 'stalled'
  mayHaveArrived?: true
  /** Its sender's cleanup once the host has it, whichever read shows that. */
  delivered?: (entry: BotItemPendingComment) => void
}

export type BotItemPendingPreparedUpload = {
  text: string
  paths: readonly string[]
  rewrittenTextPaths?: Readonly<Record<string, string>>
}

export type BotItemPendingCommentUpload = {
  prepare: (controls: {
    onProgress?: () => void
    signal?: AbortSignal
  }) => Promise<BotItemPendingPreparedUpload>
  release: () => void
}

export type BotItemPendingCommentDelivery = {
  post: (entry: BotItemPendingComment) => Promise<unknown>
  prepareAttachments?: (entry: BotItemPendingComment) => BotItemPendingCommentUpload | null
  failed: (error: unknown, replaced: boolean) => void
  returnText: (text: string, entry: BotItemPendingComment) => void
  refresh: () => void
  requestIds: boolean
  questionIds: boolean
  plain: boolean
  skills?: boolean
  skipped?: boolean
  person?: BotChatPerson
  delivered?: (entry: BotItemPendingComment) => void
  /** Whether a comment the host took stays until a read shows its event; without this, it does. */
  showsTaken?: () => boolean
}

export type BotItemPendingComments = {
  shown: readonly BotItemPendingComment[]
  send: (
    text: string,
    paths: readonly string[],
    after: string | null,
    questionId?: string,
    plain?: boolean,
    skills?: readonly BotItemCommentSkill[],
    skipped?: readonly number[],
    intent?: BotItemPendingIntent
  ) => void
  retry: (id: string) => void
  discard: (id: string) => void
}

type PendingUploadState = {
  handle: BotItemPendingCommentUpload
  abort: AbortController | null
  timer: ReturnType<typeof setTimeout> | null
  attempt: number
}

export type PendingUploadOutcome =
  | ({ status: 'prepared' } & BotItemPendingPreparedUpload)
  | { status: 'stalled' }
  | { status: 'failed' }
  | { status: 'discarded' }

const uploads = new Map<string, PendingUploadState>()

function clearTimer(state: PendingUploadState): void {
  if (state.timer !== null) {
    clearTimeout(state.timer)
    state.timer = null
  }
}

export function applyPreparedBotItemUpload(
  entry: BotItemPendingComment,
  prepared: BotItemPendingPreparedUpload
): BotItemPendingComment {
  const originalText =
    entry.originalText ?? (typeof entry.event.data.text === 'string' ? entry.event.data.text : '')
  return {
    ...entry,
    originalText,
    ...(prepared.rewrittenTextPaths ? { rewrittenTextPaths: prepared.rewrittenTextPaths } : {}),
    paths: prepared.paths,
    event: {
      ...entry.event,
      data: {
        ...entry.event.data,
        text: prepared.text,
        images: pendingCommentImages(prepared.paths)
      }
    },
    uploadState: undefined,
    uploadFailureReason: undefined
  }
}

export function pendingCommentImages(paths: readonly string[]) {
  return paths.map((path) => ({ path, name: path.split(/[\\/]/).pop() ?? path, bytes: 0 }))
}

export function registerBotItemPendingUpload(
  id: string,
  handle: BotItemPendingCommentUpload
): void {
  uploads.set(id, { handle, abort: null, timer: null, attempt: 0 })
}

export function hasBotItemPendingUpload(id: string): boolean {
  return uploads.has(id)
}

export function releaseBotItemPendingUpload(id: string): void {
  const state = uploads.get(id)
  if (!state) {
    return
  }
  uploads.delete(id)
  clearTimer(state)
  state.abort = null
  state.handle.release()
}

export function discardBotItemPendingUpload(id: string): void {
  const state = uploads.get(id)
  if (!state) {
    return
  }
  uploads.delete(id)
  state.attempt += 1
  clearTimer(state)
  if (state.abort) {
    const abort = state.abort
    state.abort = null
    abort.abort('dismiss')
  }
  state.handle.release()
}

export function prepareBotItemPendingUpload(id: string): Promise<PendingUploadOutcome> | null {
  const state = uploads.get(id)
  if (!state) {
    return null
  }
  clearTimer(state)
  if (state.abort) {
    const previous = state.abort
    state.abort = null
    previous.abort('retry')
  }
  const currentAttempt = (state.attempt += 1)
  const controller = new AbortController()
  state.abort = controller
  return new Promise<PendingUploadOutcome>((resolve) => {
    let settled = false
    const finish = (outcome: PendingUploadOutcome): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimer(state)
      if (state.abort === controller) {
        state.abort = null
      }
      resolve(outcome)
    }
    const resetStallTimer = (): void => {
      clearTimer(state)
      state.timer = setTimeout(() => {
        if (state.attempt !== currentAttempt || settled) {
          return
        }
        controller.abort('stalled')
        finish({ status: 'stalled' })
      }, BOT_ITEM_UPLOAD_STALL_TIMEOUT_MS)
    }
    controller.signal.addEventListener(
      'abort',
      () => {
        if (controller.signal.reason === 'dismiss') {
          finish({ status: 'discarded' })
        }
      },
      { once: true }
    )
    resetStallTimer()
    void state.handle
      .prepare({
        onProgress: () => {
          if (state.attempt === currentAttempt && !settled) {
            resetStallTimer()
          }
        },
        signal: controller.signal
      })
      .then(
        (prepared) => {
          if (state.attempt !== currentAttempt || settled) {
            return
          }
          finish({
            status: 'prepared',
            text: prepared.text,
            paths: prepared.paths,
            ...(prepared.rewrittenTextPaths
              ? { rewrittenTextPaths: prepared.rewrittenTextPaths }
              : {})
          })
        },
        () => {
          if (state.attempt !== currentAttempt || settled) {
            return
          }
          if (!controller.signal.aborted) {
            controller.abort('failed')
          }
          finish({ status: 'failed' })
        }
      )
  })
}
