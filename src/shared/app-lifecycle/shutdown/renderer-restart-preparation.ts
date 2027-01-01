import {
  ORCA_EDITOR_HAND_OVER_TEXT_EVENT,
  ORCA_EDITOR_PREPARE_HOT_EXIT_EVENT,
  ORCA_EDITOR_TEXT_HANDED_OVER_EVENT,
  type EditorPrepareHotExitDetail
} from '../../editor/saving/editor-save-events'
import {
  consumeShutdownCheckpointFailureReason,
  ORCA_RENDERER_SHUTDOWN_CHECKPOINT_ABORTED_EVENT,
  ORCA_RENDERER_SHUTDOWN_CHECKPOINT_FAILED_EVENT,
  ORCA_RENDERER_SHUTDOWN_CHECKPOINT_RENEW_EVENT
} from './renderer-shutdown-events'
import { withTimeoutResult } from '../../concurrency/promise-timeout-fallback'
import type { UpdateStatus } from '../../updater/update-status-types'

type AppRestartPrepOptions = {
  startedEventName: string
  abortedEventName: string
  /** Joins the durable write of the state the checkpoint staged; rejects if it failed. */
  awaitCheckpoint: () => Promise<void>
  isCanceled?: () => boolean
}

const EDITOR_TEXT_WAIT_MS = 2_000

/** Editors keep the newest typing to themselves for a moment; the checkpoint can only save what they hand over. */
function requestEditorText(eventTarget: EventTarget): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(limit)
      eventTarget.removeEventListener(ORCA_EDITOR_TEXT_HANDED_OVER_EVENT, done)
      resolve()
    }
    const limit = setTimeout(done, EDITOR_TEXT_WAIT_MS)
    eventTarget.addEventListener(ORCA_EDITOR_TEXT_HANDED_OVER_EVENT, done)
    // Canceled means an editor needs longer and says when it is done.
    if (
      eventTarget.dispatchEvent(new Event(ORCA_EDITOR_HAND_OVER_TEXT_EVENT, { cancelable: true }))
    ) {
      done()
    }
  })
}

function requestEditorHotExitBackup(eventTarget: EventTarget): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let claimed = false
    eventTarget.dispatchEvent(
      new CustomEvent<EditorPrepareHotExitDetail>(ORCA_EDITOR_PREPARE_HOT_EXIT_EVENT, {
        detail: {
          claim: () => {
            claimed = true
          },
          resolve,
          reject: (message) => {
            reject(new Error(message))
          }
        }
      })
    )

    // The preload's event loses its callbacks, so nobody claims it. Never ask after a claim: the editor's refusal would be lost.
    if (!claimed) {
      void requestEditorText(eventTarget).then(resolve)
    }
  })
}

export async function prepareRendererForAppRestart(
  eventTarget: EventTarget,
  { startedEventName, abortedEventName, awaitCheckpoint, isCanceled }: AppRestartPrepOptions
): Promise<void> {
  eventTarget.dispatchEvent(new Event(startedEventName))
  let checkpointFailed = false

  try {
    await requestEditorHotExitBackup(eventTarget)
    if (isCanceled?.()) {
      return
    }
    const markCheckpointFailed = (): void => {
      checkpointFailed = true
    }
    eventTarget.addEventListener(
      ORCA_RENDERER_SHUTDOWN_CHECKPOINT_FAILED_EVENT,
      markCheckpointFailed
    )
    try {
      // Why: the aggregate unload verdict also includes unrelated listeners.
      eventTarget.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    } finally {
      eventTarget.removeEventListener(
        ORCA_RENDERER_SHUTDOWN_CHECKPOINT_FAILED_EVENT,
        markCheckpointFailed
      )
    }
    if (checkpointFailed) {
      // The guard swallows persist errors; its out-of-band reason gives the update dialog the actual cause.
      const reason = consumeShutdownCheckpointFailureReason()
      throw new Error(
        reason
          ? `Renderer shutdown checkpoint was not completed: ${reason}`
          : 'Renderer shutdown checkpoint was not completed.'
      )
    }
    // Await durability: synchronous checkpoint staging alone cannot survive a crash or power loss.
    await awaitCheckpoint()
  } catch (error) {
    // Preserve the retry-then-degrade budget for the next user restart attempt.
    eventTarget.dispatchEvent(
      new Event(
        checkpointFailed ? ORCA_RENDERER_SHUTDOWN_CHECKPOINT_ABORTED_EVENT : abortedEventName
      )
    )
    throw error
  }
}

const RENEWAL_STEP_TIMEOUT_MS = 5_000

/** Saves a window prepared for a restart that then had to wait. It stays prepared, whatever fails or hangs here. */
export async function renewRendererRestartCheckpoint(
  eventTarget: EventTarget,
  awaitCheckpoint: () => Promise<void>
): Promise<void> {
  await withTimeoutResult(requestEditorHotExitBackup(eventTarget), RENEWAL_STEP_TIMEOUT_MS)
  eventTarget.dispatchEvent(new Event(ORCA_RENDERER_SHUTDOWN_CHECKPOINT_RENEW_EVENT))
  await withTimeoutResult(awaitCheckpoint(), RENEWAL_STEP_TIMEOUT_MS)
}

export type UpdaterQuitAbortRelay = {
  markPrepared: () => void
  abort: () => void
  handleStatus: (status: UpdateStatus) => void
}

export function createUpdaterQuitAbortRelay(
  eventTarget: EventTarget,
  abortedEventName: string
): UpdaterQuitAbortRelay {
  let prepared = false
  const abort = (): void => {
    if (!prepared) {
      return
    }
    prepared = false
    eventTarget.dispatchEvent(new Event(abortedEventName))
  }

  return {
    markPrepared(): void {
      prepared = true
    },
    abort,
    handleStatus(status): void {
      // quitAndInstall only schedules work; a later updater error means the app remains open.
      if (status.state === 'error') {
        abort()
      }
    }
  }
}
