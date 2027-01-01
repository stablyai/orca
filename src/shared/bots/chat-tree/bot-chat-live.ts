// Effective live status and host-qualified usage-limit stop matching for bot chat rows.
import {
  canonicalExecutionHostId,
  isUnresolvedOwnerHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import { botWorkspaceHostKey } from '../workspaces/bot-workspace-chats'
import { chatRunningCount, type BotChatTreeChat, type BotChatTreeWorker } from './bot-chat-tree'

export type BotChatEffectiveLive = 'needs-you' | 'working' | 'stopped' | 'idle'

/** Host-qualified (`${hostId}\0${worktreeId}`) workspace keys currently stopped on a usage limit. */
export type BotChatStoppedWorktrees = Pick<ReadonlySet<string>, 'has'>

type BotChatStopFacts =
  | boolean
  | {
      chatStopped?: boolean
      stoppedWorktrees?: BotChatStoppedWorktrees
      botHostId?: string
    }

export type BotChatLiveSource = Pick<BotChatTreeChat, 'live'> &
  Partial<
    Pick<
      BotChatTreeChat,
      | 'chatId'
      | 'liveSessionId'
      | 'waitsOnBackground'
      | 'running'
      | 'runningTotal'
      | 'finished'
      | 'itemNeedsYou'
    >
  >

/** Execution host in viewer coordinates for a worker's usage-limit stop lookup and feed subscription,
 *  or null when the worker runs on an unnamed/invalid remote host or its host id cannot be normalized. */
export function botChatTreeWorkerStopHostId(
  worker: Pick<BotChatTreeWorker, 'hostId' | 'host'>,
  botHostId: string = LOCAL_EXECUTION_HOST_ID
): ExecutionHostId | null {
  const botHost = canonicalExecutionHostId(botHostId)
  const resolvedBotHost = botHost && !isUnresolvedOwnerHostId(botHost) ? botHost : null
  if (worker.hostId !== undefined) {
    const workerHost = canonicalExecutionHostId(worker.hostId)
    if (!workerHost || isUnresolvedOwnerHostId(workerHost)) {
      return null
    }
    return workerHost === LOCAL_EXECUTION_HOST_ID ? resolvedBotHost : workerHost
  }
  if (worker.host === 'remote') {
    return null
  }
  return resolvedBotHost
}

/** Host-qualified workspace key (`${hostId}\0${worktreeId}`) in viewer coordinates, or null when the
 *  worker has no workspace or runs on an unnamed/invalid remote host. */
export function botChatTreeWorkerHostKey(
  worker: Pick<BotChatTreeWorker, 'worktreeId' | 'hostId' | 'host'>,
  botHostId: string = LOCAL_EXECUTION_HOST_ID
): string | null {
  if (!worker.worktreeId) {
    return null
  }
  const viewerHost = botChatTreeWorkerStopHostId(worker, botHostId)
  return viewerHost ? botWorkspaceHostKey(viewerHost, worker.worktreeId) : null
}

/** Only an unsettled `running` worker can match a workspace usage-limit stop. */
export function botChatTreeWorkerCanBeUsageLimitStopped(
  worker: Pick<BotChatTreeWorker, 'state' | 'settledAt'>
): boolean {
  return worker.state === 'running' && typeof worker.settledAt !== 'number'
}

export function botChatTreeWorkerIsStopped(
  worker: Pick<BotChatTreeWorker, 'state' | 'settledAt' | 'worktreeId' | 'hostId' | 'host'>,
  stoppedWorktrees?: BotChatStoppedWorktrees,
  botHostId: string = LOCAL_EXECUTION_HOST_ID
): boolean {
  if (!stoppedWorktrees || !botChatTreeWorkerCanBeUsageLimitStopped(worker)) {
    return false
  }
  const key = botChatTreeWorkerHostKey(worker, botHostId)
  return key !== null && stoppedWorktrees.has(key)
}

export function botChatStoppedWorkers(
  chat: Partial<Pick<BotChatTreeChat, 'running'>>,
  stoppedWorktrees?: BotChatStoppedWorktrees,
  botHostId: string = LOCAL_EXECUTION_HOST_ID
): BotChatTreeWorker[] {
  if (!stoppedWorktrees) {
    return []
  }
  return (chat.running ?? []).filter((worker) =>
    botChatTreeWorkerIsStopped(worker, stoppedWorktrees, botHostId)
  )
}

/** A chat row's effective live status: Needs you first, then actively working (replying or running
 *  workers not stopped on a usage limit; never settled finished workers), then usage-limit stop, else idle. */
export function botChatEffectiveLive(
  chat: BotChatLiveSource,
  stop: BotChatStopFacts = false
): BotChatEffectiveLive {
  if (
    chat.live === 'needs-you' ||
    (chat.running?.some((worker) => worker.state === 'needs-you') ?? false) ||
    chat.itemNeedsYou === true
  ) {
    return 'needs-you'
  }
  const stoppedWorktrees = typeof stop === 'object' ? stop.stoppedWorktrees : undefined
  const botHostId = typeof stop === 'object' ? stop.botHostId : undefined
  const runningCount = chat.running
    ? chatRunningCount(
        {
          running: chat.running,
          runningTotal: chat.runningTotal ?? chat.running.length
        },
        stoppedWorktrees,
        botHostId
      )
    : 0
  if (chat.live === 'replying' || runningCount > 0) {
    return 'working'
  }
  const isStopped =
    typeof stop === 'boolean'
      ? stop
      : Boolean(stop.chatStopped) ||
        botChatStoppedWorkers(chat, stoppedWorktrees, botHostId).length > 0
  return isStopped ? 'stopped' : 'idle'
}
