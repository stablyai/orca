// Which finished workers a chat shows: an attempt's failure goes once its Task is retried, and rows read
// on earlier pages stay until something newer says otherwise.
import type { BotChatTreeWorker } from './bot-chat-tree'
import {
  botChatTreeCursor,
  finishedOrder,
  type BotChatTreeDispatch,
  type BotChatTreePlaced
} from './bot-chat-tree-model'

/** A Task's latest attempt as Orca's retry admission reads it. */
export type BotTaskLatestAttempt = {
  /** The paired server's Dispatch its placement holds; a local start retires the placement. */
  placed: string | null
  /** Its newest local Dispatch by write order, and when it was created. */
  local: { id: string; createdAt: number } | null
}

/** The attempt that speaks for this one's Task now, when a newer one does. Unsure, it says none, so a
 *  failure is never hidden by an attempt that may be older. */
function newerAttempt(
  dispatch: Pick<BotChatTreeDispatch, 'id' | 'at' | 'serverEnvironmentId'>,
  latest: BotTaskLatestAttempt | undefined
): string | null {
  if (!latest) {
    return null
  }
  if (latest.placed) {
    return latest.placed === dispatch.id ? null : latest.placed
  }
  if (!latest.local || latest.local.id === dispatch.id) {
    return null
  }
  // A server's attempt is in no local write order: only a local start made after it settled is newer.
  return !dispatch.serverEnvironmentId || latest.local.createdAt > dispatch.at
    ? latest.local.id
    : null
}

/** The failed attempts whose Task ran a newer attempt since, so their error no longer stands. The newer
 *  attempt may be any bot's; one whose chat was deleted (`hidden`) shows nothing, so the failure stays. */
export function retriedFailures(
  placed: readonly BotChatTreePlaced[],
  latest: ReadonlyMap<string, BotTaskLatestAttempt>,
  hidden: ReadonlySet<string> = new Set()
): Set<string> {
  const retired = new Set<string>()
  for (const { dispatch } of placed) {
    if (!dispatch.failed || !dispatch.taskId) {
      continue
    }
    const newer = newerAttempt(dispatch, latest.get(dispatch.taskId))
    if (newer && !hidden.has(newer)) {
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
