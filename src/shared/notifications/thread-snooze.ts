import type { AgentTurnOutcome } from '../agent-status/lifecycle/agent-turn-outcome'
import type { AgentStatusEntry } from '../agent-status/contracts/agent-status-types'
import type { AgentChildWorkView } from '../agent-status/child-work/agent-status-child-work-view'
import type { AgentSubagentSnapshot } from '../agent-status/contracts/agent-status-subagent-snapshot'
import type { AgentSessionStatusSummary } from '../agent-session/agent-session-wire'
import type { AgentSessionAttentionEdge } from '../agent-session/view/agent-session-attention'
import { sha256 } from '../hashing/sha256'
import { bytesToHex } from '../hashing/orca-hook-content-hash'

type WorkerPrompt = { pane: string; dispatch: string; prompts?: readonly string[] }

export type ThreadNotificationIdentity = {
  sentAt: number
  promptId?: string
  promptAt?: number
  promptInteractionId?: string
  agent: string
  provider?: string
  requests?: readonly string[]
  workerPrompts?: readonly WorkerPrompt[]
  faultAt?: number
}

export type ThreadNotificationSnooze = {
  until: number
  revision: number
  /** When this host took the choice. Its age orders choices of computers whose clocks disagree. */
  setAt?: number
  /** The host's own names for what waited when it took the snooze. Alerts go by `requests` alone. */
  standing?: readonly string[]
  /** When it brought the thread back, once it has ended. */
  returnedAt?: number
  /** The person has seen the thread since, or brought it back themselves. */
  seen?: true
  /** The person took back the snooze that this replaced. */
  undone?: true
} & (ThreadNotificationIdentity | { cleared: true; agent?: string; provider?: string })

export type ThreadNotification = Partial<ThreadNotificationIdentity> & {
  dispatch?: string
  state?: string
  outcome?: AgentTurnOutcome
}

/** An approval can ring later, after the coordinator has had a chance to answer it. */
export function workerPromptMatch(
  workers: readonly WorkerPrompt[] | undefined,
  pane: string,
  news: ThreadNotification
): 'same' | 'new' | undefined {
  if (
    !news.dispatch ||
    (news.state !== 'waiting' && news.state !== 'blocked') ||
    !Array.isArray(workers)
  ) {
    return undefined
  }
  const prompts = workers.find(
    (worker) => worker?.pane === pane && worker.dispatch === news.dispatch
  )?.prompts
  if (!Array.isArray(prompts) || !Array.isArray(news.requests) || !news.requests.length) {
    return undefined
  }
  if (news.requests.some((id) => !prompts.includes(id))) {
    return 'new'
  }
  return news.outcome && news.outcome !== 'success' ? undefined : 'same'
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

export function workingPromptId(
  entry?: Partial<Pick<AgentStatusEntry, 'prompt' | 'workingPromptDigest'>>
) {
  const prompt = entry?.prompt?.trim()
  return prompt ? threadPromptDigest(prompt) : entry?.workingPromptDigest
}

export function threadMessageIdentity(
  entry?: Partial<
    Pick<
      AgentStatusEntry,
      | 'personSentAt'
      | 'prompt'
      | 'workingPromptDigest'
      | 'promptInteractionKey'
      | 'promptInteractionDigest'
      | 'commandOnly'
      | 'restoredUnconfirmed'
    >
  >,
  observedAt?: number,
  includeStampedPrompt = false
) {
  const sentAt = entry?.personSentAt
  const promptId =
    (sentAt === undefined || includeStampedPrompt) &&
    !entry?.commandOnly &&
    !entry?.restoredUnconfirmed
      ? workingPromptId(entry)
      : undefined
  return {
    sentAt,
    promptId,
    ...(promptId && observedAt !== undefined && { promptAt: observedAt }),
    promptInteractionId: promptId
      ? (entry?.promptInteractionDigest ??
        (entry?.promptInteractionKey ? threadPromptDigest(entry.promptInteractionKey) : undefined))
      : undefined
  }
}

type PromptIdentity = Pick<ThreadNotificationIdentity, 'promptId' | 'promptInteractionId'>

// Missing evidence is common on replay and does not establish a new message.
export function hasChangedPrompt(row: PromptIdentity, prior: PromptIdentity): boolean {
  if (!row.promptId || !prior.promptId) {
    return false
  }
  return (
    row.promptId !== prior.promptId ||
    !!(
      row.promptInteractionId &&
      prior.promptInteractionId &&
      row.promptInteractionId !== prior.promptInteractionId
    )
  )
}

type RequestStatus = Partial<
  Pick<
    AgentStatusEntry,
    | 'stateStartedAt'
    | 'interactivePrompt'
    | 'mainAgent'
    | 'children'
    | 'subagents'
    | 'pendingPromptIds'
  >
>

export function childRequestId(child: AgentChildWorkView | AgentSubagentSnapshot): string {
  const key =
    'invocation' in child
      ? [child.id, child.invocation.invocationId, child.invocation.generation]
      : [child.id, child.lastWaitAt ?? child.startedAt]
  return `child:${JSON.stringify(key)}`
}

export function isWaitingChild(child: AgentChildWorkView | AgentSubagentSnapshot): boolean {
  return child.state === 'waiting' && (!('membership' in child) || child.membership === 'live')
}

/** The aggregate wait clock survives restatements of the lead's own status. */
export function pendingRequestIds(entry?: RequestStatus, fallbackAt?: number): string[] {
  const ids = entry?.pendingPromptIds?.map((id) => `chat:${id}`) ?? []
  const started = entry?.stateStartedAt ?? fallbackAt
  if (entry?.interactivePrompt && started !== undefined) {
    ids.push(`terminal:${started}:${threadPromptDigest(entry.interactivePrompt)}`)
  }
  const lead = entry?.mainAgent?.state
  const needsLeadId = !ids.length && (lead === 'waiting' || lead === 'blocked')
  for (const child of entry?.children ?? entry?.subagents ?? []) {
    if (isWaitingChild(child)) {
      ids.push(childRequestId(child))
    }
  }
  if (started !== undefined && (!ids.length || needsLeadId)) {
    ids.push(`state:${started}`)
  }
  return ids
}

export function terminalNotificationRequests(
  state: string | undefined,
  entry: RequestStatus | undefined
): string[] | undefined {
  if (state !== 'waiting' && state !== 'blocked') {
    return undefined
  }
  const ids = pendingRequestIds(entry)
  return ids.length ? ids : undefined
}

export function hasNewThreadMessage(
  snooze: ThreadNotificationIdentity,
  news: ThreadNotification
): boolean {
  // Client-side terminal output and host observations have independent clocks.
  if (snooze.promptId && snooze.promptAt === undefined) {
    return hasChangedPrompt(news, snooze)
  }
  if (news.sentAt !== undefined) {
    return news.sentAt > snooze.sentAt
  }
  if (
    news.promptAt !== undefined &&
    snooze.promptAt !== undefined &&
    news.promptAt < snooze.promptAt
  ) {
    return false
  }
  return hasChangedPrompt(news, snooze)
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
    !hasNewThreadMessage(snooze, news)
  )
}
