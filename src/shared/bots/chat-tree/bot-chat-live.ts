// Effective live status and host-qualified usage-limit stop matching for bot chat rows.
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import { botWorkspaceHostKey } from '../workspaces/bot-workspace-chats'
import { chatRunningCount, type BotChatTreeChat, type BotChatTreeWorker } from './bot-chat-tree'

export type BotChatEffectiveLive = 'needs-you' | 'working' | 'stopped' | 'idle'

/** Host-qualified (`${hostId}\0${worktreeId}`) workspace keys currently stopped on a usage limit. */
export type BotChatStoppedWorktrees = Pick<ReadonlySet<string>, 'has'>

export type BotChatStopFacts =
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
      'chatId' | 'liveSessionId' | 'running' | 'runningTotal' | 'finished' | 'itemNeedsYou'
    >
  >

/** Host-qualified workspace key (`${hostId}\0${worktreeId}`) in viewer coordinates, or null when the
 *  worker has no workspace or runs on an unnamed remote host. */
export function botChatTreeWorkerHostKey(
  worker: Pick<BotChatTreeWorker, 'worktreeId' | 'hostId' | 'host'>,
  botHostId: string = LOCAL_EXECUTION_HOST_ID
): string | null {
  if (!worker.worktreeId || (worker.host === 'remote' && !worker.hostId)) {
    return null
  }
  const host = worker.hostId ?? LOCAL_EXECUTION_HOST_ID
  const viewerHost = host === LOCAL_EXECUTION_HOST_ID ? botHostId : host
  return botWorkspaceHostKey(viewerHost, worker.worktreeId)
}

export function botChatTreeWorkerIsStopped(
  worker: Pick<BotChatTreeWorker, 'state' | 'worktreeId' | 'hostId' | 'host'>,
  stoppedWorktrees?: BotChatStoppedWorktrees,
  botHostId: string = LOCAL_EXECUTION_HOST_ID
): boolean {
  if (worker.state === 'needs-you' || !stoppedWorktrees) {
    return false
  }
  const key = botChatTreeWorkerHostKey(worker, botHostId)
  return key !== null && stoppedWorktrees.has(key)
}

export function botChatStoppedWorkers(
  chat: Partial<Pick<BotChatTreeChat, 'running' | 'finished'>>,
  stoppedWorktrees?: BotChatStoppedWorktrees,
  botHostId: string = LOCAL_EXECUTION_HOST_ID
): BotChatTreeWorker[] {
  if (!stoppedWorktrees) {
    return []
  }
  return [...(chat.running ?? []), ...(chat.finished ?? [])].filter((worker) =>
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
