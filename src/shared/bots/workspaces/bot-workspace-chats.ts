// Which chat each of a bot's workspaces sits under, for `bots.chatTree`.
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { OrchestrationSessionWorker } from '../../orchestration-session-workers'
import type { BotChatTreeWorker } from '../chat-tree/bot-chat-tree'
import type {
  BotChatTreeCursor,
  BotChatTreeExtra,
  BotChatTreePlaced
} from '../chat-tree/bot-chat-tree-model'

/** Each workspace under the chat of its newest Dispatch, else the bot chat that created or took it over, else Home. */
export function botWorkspaceChats(
  placed: readonly BotChatTreePlaced[],
  extras: readonly BotChatTreeExtra[],
  home: string,
  homeWorkspaceIds: readonly string[] = [],
  workspaceOriginChats: Readonly<Record<string, string>> = {}
): Record<string, string> {
  const newest = new Map<string, { chatId: string; at: number }>()
  const consider = (worktreeId: string | null | undefined, chatId: string, at: number): void => {
    const current = worktreeId ? newest.get(worktreeId) : undefined
    if (worktreeId && (!current || current.at < at)) {
      newest.set(worktreeId, { chatId, at })
    }
  }
  for (const { dispatch, chatId } of placed) {
    consider(dispatch.worktreeId, chatId, dispatch.at)
  }
  const map: Record<string, string> = {}
  for (const worktreeId of homeWorkspaceIds) {
    map[worktreeId] = home
  }
  // Local non-Dispatch agents default to Home unless an origin chat or Dispatch places them; paired
  // extras skip fallback Home so clients can resolve the remote workspace's durable originChatSessionId.
  for (const extra of extras) {
    const worktreeId = extra.worker.worktreeId
    if (worktreeId && !extra.worker.hostId && !Object.hasOwn(map, worktreeId)) {
      map[worktreeId] = home
    }
  }
  for (const [worktreeId, chatId] of Object.entries(workspaceOriginChats)) {
    map[worktreeId] = chatId
  }
  for (const [worktreeId, { chatId }] of newest) {
    map[worktreeId] = chatId
  }
  return map
}

/** Host-qualified key for `workspaceChatsByHost`, isolating same-id twins across hosts. */
export function botWorkspaceHostKey(hostId: string, worktreeId: string): string {
  return `${hostId}\0${worktreeId}`
}

/** Where a Dispatch's workspace is, as the bot's own host names it. */
export function botDispatchHost(
  dispatch: BotChatTreePlaced['dispatch'],
  workers?: ReadonlyMap<string, Pick<OrchestrationSessionWorker, 'hostEnvironmentId'>>
): ExecutionHostId {
  const envId =
    dispatch.serverEnvironmentId ??
    dispatch.hostEnvironmentId ??
    workers?.get(dispatch.id)?.hostEnvironmentId
  return envId ? toRuntimeExecutionHostId(envId) : LOCAL_EXECUTION_HOST_ID
}

/** Unpaginated host-qualified placement (`${hostId}\0${worktreeId}` -> chatId): Dispatches beat resolved
 *  local/paired origins so paginated Dispatches preserve precedence and remapped hidden origins stay aligned. */
export function botDispatchWorkspaceChatsByHost(
  placed: readonly BotChatTreePlaced[],
  workers?: ReadonlyMap<string, Pick<OrchestrationSessionWorker, 'hostEnvironmentId'>>,
  extras: readonly BotChatTreeExtra[] = [],
  workspaceOriginChats: Readonly<Record<string, string>> = {}
): Record<string, string> {
  const newest = new Map<string, { chatId: string; at: number }>()
  for (const { dispatch, chatId } of placed) {
    if (!dispatch.worktreeId) {
      continue
    }
    const key = botWorkspaceHostKey(botDispatchHost(dispatch, workers), dispatch.worktreeId)
    const current = newest.get(key)
    if (!current || current.at < dispatch.at) {
      newest.set(key, { chatId, at: dispatch.at })
    }
  }
  const map: Record<string, string> = {}
  for (const [worktreeId, chatId] of Object.entries(workspaceOriginChats)) {
    map[botWorkspaceHostKey(LOCAL_EXECUTION_HOST_ID, worktreeId)] = chatId
  }
  for (const extra of extras) {
    if (extra.worker.worktreeId && extra.originChatSessionId) {
      const host = extra.worker.hostId ?? LOCAL_EXECUTION_HOST_ID
      map[botWorkspaceHostKey(host, extra.worker.worktreeId)] = extra.originChatSessionId
    }
  }
  for (const [key, { chatId }] of newest) {
    map[key] = chatId
  }
  return map
}

/** Chat an extra (non-Dispatch agent) lands under: its visible open origin chat, else Home. */
export function extraTargetChatId(
  extra: BotChatTreeExtra,
  home: string,
  workspaceOriginChats?: Readonly<Record<string, string>>,
  chatsById?: ReadonlyMap<string, { closed: boolean }>
): string {
  const origin =
    extra.originChatSessionId ??
    (extra.worker.worktreeId && !extra.worker.hostId
      ? workspaceOriginChats?.[extra.worker.worktreeId]
      : undefined)
  const originChat = origin ? chatsById?.get(origin) : undefined
  return origin && originChat && (extra.settled || !originChat.closed) ? origin : home
}

/** Newest first; the key breaks ties, so a cursor names one place in the list. */
export function finishedRefOrder(
  a: { at: number; key: string },
  b: { at: number; key: string }
): number {
  return b.at - a.at || (a.key < b.key ? 1 : a.key > b.key ? -1 : 0)
}

/** A worker's place in its chat's finished list, for the next page's cursor. */
export function botChatTreeCursor(worker: BotChatTreeWorker): BotChatTreeCursor {
  return { at: worker.settledAt ?? worker.startedAt, key: worker.key }
}

/** A chat's finished list as a surface shows it: the host's newest plus the pages it read, each once,
 *  in list order. Rows read earlier stay, so one finishing between pages never opens a gap; one running
 *  again (its terminal turned up) shows only as running. */
export function mergeShownFinished(
  newest: readonly BotChatTreeWorker[],
  loaded: readonly BotChatTreeWorker[],
  runningKeys?: ReadonlySet<string>
): BotChatTreeWorker[] {
  const retained = runningKeys ? loaded.filter((worker) => !runningKeys.has(worker.key)) : loaded
  const byKey = new Map([...retained, ...newest].map((worker) => [worker.key, worker]))
  const order = (a: BotChatTreeWorker, b: BotChatTreeWorker): number =>
    finishedRefOrder(botChatTreeCursor(a), botChatTreeCursor(b))
  return [...byKey.values()].sort(order)
}
