import type { AgentTurnOutcome } from '../agent-status/lifecycle/agent-turn-outcome'
import type { AgentSessionStatusSummary } from '../agent-session/agent-session-wire'
import type { AgentSessionAttentionEdge } from '../agent-session/view/agent-session-attention'
import { sha256 } from '../hashing/sha256'
import { bytesToHex } from '../hashing/orca-hook-content-hash'

type WorkerPrompt = { pane: string; dispatch: string; prompts?: readonly string[] }

export type ThreadNotificationIdentity = {
  sentAt: number
  agent: string
  provider?: string
  requests?: readonly string[]
  workerPrompts?: readonly WorkerPrompt[]
  faultAt?: number
}

export type ThreadNotificationSnooze = {
  until: number
  revision: number
} & (ThreadNotificationIdentity | { cleared: true })

export type ThreadNotification = Partial<ThreadNotificationIdentity> & {
  dispatch?: string
  state?: string
  outcome?: AgentTurnOutcome
}

/** An approval can ring later, after the coordinator has had a chance to answer it. */
export function isQuietWorkerPrompt(
  workers: readonly WorkerPrompt[] | undefined,
  pane: string,
  news: ThreadNotification
): boolean {
  if (
    !news.dispatch ||
    (news.state !== 'waiting' && news.state !== 'blocked') ||
    (news.outcome && news.outcome !== 'success') ||
    !Array.isArray(workers)
  ) {
    return false
  }
  const prompts = workers.find(
    (worker) => worker?.pane === pane && worker.dispatch === news.dispatch
  )?.prompts
  return (
    Array.isArray(prompts) &&
    Array.isArray(news.requests) &&
    !!news.requests.length &&
    news.requests.every((id) => prompts.includes(id))
  )
}

export function chatPromptIds(summary: AgentSessionStatusSummary): readonly string[] | undefined {
  const blocking = summary.pendingPromptIds
  const ids =
    Array.isArray(blocking) &&
    blocking.length &&
    blocking.every((id) => typeof id === 'string' && id)
      ? blocking
      : undefined
  const asyncId = summary.awaitsAnswer && summary.awaitsQuestion?.itemId
  return typeof asyncId === 'string' && asyncId ? [...(ids ?? []), asyncId] : ids
}

export function chatNotificationRequests(
  edge: AgentSessionAttentionEdge,
  summary?: AgentSessionStatusSummary | null
): string[] | undefined {
  if (edge.type === 'prompt') {
    return [`chat:${edge.prompt.promptId}`]
  }
  return edge.completion.awaitingUser && summary
    ? chatPromptIds(summary)?.map((id) => `chat:${id}`)
    : undefined
}

/** Keep prompts and commands out of thread history. */
export function threadPromptDigest(prompt: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(prompt)))
}

export function terminalRequestId(started: number, prompt?: string): string {
  return prompt ? `terminal:${started}:${threadPromptDigest(prompt)}` : `state:${started}`
}

export function terminalNotificationRequests(
  state?: string,
  started?: number,
  prompt?: string
): string[] | undefined {
  return (state === 'waiting' || state === 'blocked') && started !== undefined
    ? [terminalRequestId(started, prompt)]
    : undefined
}

/** A new request, a fault or a different agent reusing the pane ends the mute. */
export function isQuietThreadFinish(
  snooze: ThreadNotificationIdentity,
  news: ThreadNotification
): boolean {
  return (
    ((news.state !== 'waiting' && news.state !== 'blocked') ||
      (Array.isArray(news.requests) &&
        !!news.requests.length &&
        news.requests.every((id) => snooze.requests?.includes(id)))) &&
    ((news.outcome !== 'failure' &&
      news.outcome !== 'interruption' &&
      news.outcome !== 'unconfirmed') ||
      (news.faultAt !== undefined && news.faultAt === snooze.faultAt)) &&
    (!news.agent || news.agent === snooze.agent) &&
    (!news.provider || !snooze.provider || news.provider === snooze.provider) &&
    (news.sentAt ?? 0) <= snooze.sentAt
  )
}
