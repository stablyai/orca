// Which finished workers a chat shows: an attempt's failure goes once its Task is retried, and rows read
// on earlier pages stay until something newer says otherwise.
import type { BotChatTreeWorker } from './bot-chat-tree'
import { botChatTreeCursor, finishedOrder, type BotChatTreePlaced } from './bot-chat-tree-model'

/** A Task's attempts with the order Orca records for them, and no clock. */
export type BotTaskAttempts = {
  /** Local Dispatches: `seq` is write order; `retryOf` the attempt it retried. */
  local: readonly { id: string; seq: number; retryOf?: string; workerSessionId?: string }[]
}

type Attempt = { id: string; workerSessionId?: string }

/** The local attempts made after `id`: by write order after a local one, and from a local retry of a
 *  paired server's attempt on. A server's own attempts carry no order here, so they retire nothing
 *  and nothing retires a local failure on their account; both keep showing. */
function attemptsAfter(task: BotTaskAttempts, id: string): Attempt[] {
  const local = task.local.find((attempt) => attempt.id === id)
  if (local) {
    return task.local.filter((attempt) => attempt.seq > local.seq)
  }
  const retry = task.local.find((attempt) => attempt.retryOf === id)
  return retry ? task.local.filter((attempt) => attempt.seq >= retry.seq) : []
}

/** The failed attempts whose Task ran a newer attempt since, so their error no longer stands. Only an
 *  attempt Orca's own records place after it retires one, so a failure is never hidden by one that
 *  may be older. Attempts `hidden` (their chat deleted, any bot's) show nothing, so retire nothing. */
export function retriedFailures(
  placed: readonly BotChatTreePlaced[],
  attempts: ReadonlyMap<string, BotTaskAttempts>,
  hidden: (attempt: Attempt) => boolean = () => false
): Set<string> {
  const retired = new Set<string>()
  for (const { dispatch } of placed) {
    const task = dispatch.failed && dispatch.taskId ? attempts.get(dispatch.taskId) : undefined
    if (task && attemptsAfter(task, dispatch.id).some((attempt) => !hidden(attempt))) {
      retired.add(dispatch.id)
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
