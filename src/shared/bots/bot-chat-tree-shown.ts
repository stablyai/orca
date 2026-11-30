// Which finished workers a chat shows: an attempt's failure goes once its Task is retried, and rows read
// on earlier pages stay until something newer says otherwise.
import type { BotChatTreeWorker } from './bot-chat-tree'
import {
  botChatTreeCursor,
  finishedOrder,
  type BotChatTreeDispatch,
  type BotChatTreePlaced
} from './bot-chat-tree-model'

/** A Task's attempts as Orca's retry admission orders them. */
export type BotTaskAttempts = {
  /** Its placement on a paired server, when one holds it: that server's Dispatch is the newest
   *  attempt once it has one. Only a local start (or a reset, which drops the server's records too)
   *  retires a placement that holds a Dispatch. */
  placement: { dispatchId: string | null } | null
  /** Its local Dispatches in write order, oldest first. */
  local: readonly BotTaskAttempt[]
}

export type BotTaskAttempt = { id: string; workerSessionId?: string }

/** The attempt that speaks for this failed one's Task now, when a newer one does. Attempts `hidden`
 *  (their chat deleted, any bot's) show nothing, so they speak for nothing; unsure, it says none, so a
 *  failure is never hidden by an attempt that may be older. */
function newerAttempt(
  dispatch: Pick<BotChatTreeDispatch, 'id' | 'serverEnvironmentId'>,
  task: BotTaskAttempts | undefined,
  hidden: (attempt: BotTaskAttempt) => boolean
): string | null {
  if (!task) {
    return null
  }
  const placed = task.placement?.dispatchId
  if (placed) {
    return placed === dispatch.id || hidden({ id: placed }) ? null : placed
  }
  if (dispatch.serverEnvironmentId) {
    // Its placement is gone, so a local start came after it: the last local attempt is newer.
    const last = task.local.at(-1)
    return !task.placement && last && !hidden(last) ? last.id : null
  }
  // The newest local attempt still shown, if it came after this one.
  for (let index = task.local.length - 1; index >= 0; index -= 1) {
    const attempt = task.local[index]!
    if (attempt.id === dispatch.id) {
      return null
    }
    if (!hidden(attempt)) {
      return attempt.id
    }
  }
  return null
}

/** The failed attempts whose Task ran a newer attempt since, so their error no longer stands. */
export function retriedFailures(
  placed: readonly BotChatTreePlaced[],
  attempts: ReadonlyMap<string, BotTaskAttempts>,
  hidden: (attempt: BotTaskAttempt) => boolean = () => false
): Set<string> {
  const retired = new Set<string>()
  for (const { dispatch } of placed) {
    if (dispatch.failed && dispatch.taskId) {
      if (newerAttempt(dispatch, attempts.get(dispatch.taskId), hidden)) {
        retired.add(dispatch.id)
      }
    }
  }
  return retired
}

/** A chat's finished list as a surface shows it: the host's newest plus the pages it read, each once,
 *  in list order. Rows read earlier stay, so one finishing between pages never opens a gap; one running
 *  again (its terminal turned up) shows only as running, and a failure the host retired goes. */
export function mergeShownFinished(
  newest: readonly BotChatTreeWorker[],
  loaded: readonly BotChatTreeWorker[],
  runningKeys?: ReadonlySet<string>,
  retired?: readonly string[]
): BotChatTreeWorker[] {
  const gone = new Set(retired)
  const retained = loaded.filter((worker) => !runningKeys?.has(worker.key) && !gone.has(worker.key))
  const byKey = new Map([...retained, ...newest].map((worker) => [worker.key, worker]))
  const order = (a: BotChatTreeWorker, b: BotChatTreeWorker): number =>
    finishedOrder({ ...botChatTreeCursor(a), key: a.key }, { ...botChatTreeCursor(b), key: b.key })
  return [...byKey.values()].sort(order)
}
