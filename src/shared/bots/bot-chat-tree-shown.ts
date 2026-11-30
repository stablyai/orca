// Which finished workers a chat shows: an attempt's failure goes once its Task is retried, and rows read
// on earlier pages stay until something newer says otherwise.
import type { BotChatTreeWorker } from './bot-chat-tree'
import { botChatTreeCursor, finishedOrder, type BotChatTreeDispatch } from './bot-chat-tree-model'

/** Without the failures their Task has since retried: a newer attempt says how the work stands, so an
 *  older one's error never outlasts a recovery. The latest attempt keeps its failure. A Task runs one
 *  attempt at a time, so an open one is the newest; settled ones compare by when they settled. */
export function withoutRetriedFailures<
  T extends { dispatch: Pick<BotChatTreeDispatch, 'at' | 'settled' | 'failed' | 'taskId'> }
>(placed: readonly T[]): T[] {
  const newest = new Map<string, number>()
  for (const { dispatch } of placed) {
    if (dispatch.taskId) {
      const at = dispatch.settled ? dispatch.at : Number.POSITIVE_INFINITY
      newest.set(dispatch.taskId, Math.max(newest.get(dispatch.taskId) ?? at, at))
    }
  }
  return placed.filter(
    ({ dispatch }) =>
      !dispatch.failed || !dispatch.taskId || (newest.get(dispatch.taskId) ?? 0) <= dispatch.at
  )
}

/** A chat's finished list as a surface shows it: the host's newest plus the pages it read, each once,
 *  in list order. Rows read earlier stay, so one finishing between pages never opens a gap; one running
 *  again (its terminal turned up) shows only as running, and a failure its Task retried since goes. */
export function mergeShownFinished(
  newest: readonly BotChatTreeWorker[],
  loaded: readonly BotChatTreeWorker[],
  running?: readonly BotChatTreeWorker[]
): BotChatTreeWorker[] {
  const runningKeys = new Set(running?.map((worker) => worker.key))
  const current = withoutRetriedFailures(
    [...(running ?? []), ...newest, ...loaded].map((worker) => ({
      worker,
      dispatch: {
        at: worker.settledAt ?? worker.startedAt,
        settled: !runningKeys.has(worker.key),
        failed: worker.state === 'failed',
        ...(worker.taskId ? { taskId: worker.taskId } : {})
      }
    }))
  )
  const kept = new Set(current.map(({ worker }) => worker))
  const retained = loaded.filter((worker) => !runningKeys.has(worker.key) && kept.has(worker))
  const byKey = new Map([...retained, ...newest].map((worker) => [worker.key, worker]))
  const order = (a: BotChatTreeWorker, b: BotChatTreeWorker): number =>
    finishedOrder({ ...botChatTreeCursor(a), key: a.key }, { ...botChatTreeCursor(b), key: b.key })
  return [...byKey.values()].sort(order)
}
