// Which finished workers a chat shows: an attempt's failure goes once its Task is retried, and rows read
// on earlier pages stay until something newer says otherwise.
import type { BotChatTreeWorker } from './bot-chat-tree'
import { botChatTreeCursor, finishedOrder, type BotChatTreePlaced } from './bot-chat-tree-model'

/** One attempt at a Task. `seq` is a local Dispatch's write order (absent for a paired server's);
 *  `createdAt` is when it was made, in whole seconds (null when unreadable). */
export type BotTaskAttempt = {
  id: string
  createdAt: number | null
  seq?: number
  workerSessionId?: string
}

/** Whether `later` was certainly made after `earlier`: two local attempts by write order, anything
 *  with a paired server's attempt by strictly later creation. A tie or an unknown says no. */
function certainlyAfter(later: BotTaskAttempt, earlier: BotTaskAttempt): boolean {
  if (later.seq !== undefined && earlier.seq !== undefined) {
    return later.seq > earlier.seq
  }
  return (
    later.createdAt !== null && earlier.createdAt !== null && later.createdAt > earlier.createdAt
  )
}

/** The failed attempts whose Task ran a newer attempt since, so their error no longer stands. Only an
 *  attempt certainly made later retires one, so a failure is never hidden by one that may be older.
 *  Attempts `hidden` (their chat deleted, any bot's) show nothing, so they retire nothing. */
export function retriedFailures(
  placed: readonly BotChatTreePlaced[],
  attempts: ReadonlyMap<string, readonly BotTaskAttempt[]>,
  hidden: (attempt: BotTaskAttempt) => boolean = () => false
): Set<string> {
  const retired = new Set<string>()
  for (const { dispatch } of placed) {
    const task = dispatch.failed && dispatch.taskId ? attempts.get(dispatch.taskId) : undefined
    const self = task?.find((attempt) => attempt.id === dispatch.id)
    if (self && task!.some((other) => !hidden(other) && certainlyAfter(other, self))) {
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
