// Desktop/mobile share live-line visibility and disclosed reasoning so its block row hides exactly while the line presents it.

import type {
  AgentSessionTurnBackgroundWaitActivity,
  AgentSessionTurnRetryActivity
} from '../../../agent-session/agent-session-wire'
import {
  selectNativeChatLiveReasoning,
  type NativeChatLiveReasoning
} from './native-chat-reasoning-row'
import type { NativeChatMessage } from '../../native-chat-types'

export type NativeChatLiveLine = {
  /** The turn is reasoning now; the label reads "Thinking" unless activity text outranks it. */
  thinking: boolean
  /** The person's Stop is ending the turn: the label reads "Stopping…" and discloses no block. */
  stopping: boolean
  activityText: string | null
  /** Structured provider retry state when the model provider is being retried. */
  retry?: AgentSessionTurnRetryActivity | null
  /** Structured passive background-wait state when the model step ended while background work runs. */
  backgroundWait?: AgentSessionTurnBackgroundWaitActivity | null
  /** The agent the turn still waits on: nothing of its reply has arrived since the person's message. */
  waitingFor: string | null
  /** That agent has not taken the message yet: the line reads "Sending to" it, not "Waiting for". */
  delivering?: boolean
  /** The open block the line discloses; its row draws nothing meanwhile. */
  reasoning: NativeChatLiveReasoning | null
}

export function nativeChatLiveLine(input: {
  /** The running turn's tail is the activity line: nothing (a prompt the reader owes) replaces it. */
  draws: boolean
  thinking: boolean
  stopping?: boolean
  activityText?: string | null
  retry?: AgentSessionTurnRetryActivity | null
  backgroundWait?: AgentSessionTurnBackgroundWaitActivity | null
  waitingFor?: string | null
  delivering?: boolean
  messages: readonly NativeChatMessage[]
  inLiveWorkingTurn: (index: number) => boolean
}): NativeChatLiveLine | null {
  if (!input.draws) {
    return null
  }
  const stopping = input.stopping === true
  const retry = input.retry ?? null
  const backgroundWait = input.backgroundWait ?? null
  return {
    thinking: input.thinking,
    stopping,
    activityText: input.activityText ?? null,
    retry,
    backgroundWait,
    waitingFor: input.waitingFor ?? null,
    ...(input.delivering ? { delivering: true } : {}),
    // Rows never say "Thinking", so the line discloses only while it is the one that does.
    reasoning:
      input.thinking && !stopping && retry === null
        ? selectNativeChatLiveReasoning(input.messages, input.inLiveWorkingTurn)
        : null
  }
}

const NATIVE_CHAT_OUTPUT_ROLES: ReadonlySet<NativeChatMessage['role']> = new Set([
  'assistant',
  'tool',
  'reasoning'
])

/** The person's newest message while nothing has answered it: system notes and sends that wait elsewhere don't count.
 *  `liveTurnAnswered` (nativeChatLiveTurnAnswered): a message queued behind a turn that already answered is not waited on. */
export function nativeChatUnansweredPrompt<
  T extends Pick<NativeChatMessage, 'role' | 'unsent' | 'pendingSend'>
>(
  rows: readonly T[],
  liveTurnAnswered: boolean | (() => boolean) = false,
  failed: (row: T) => boolean = () => false
): T | undefined {
  let index = rows.length - 1
  while (index >= 0 && (skipsUnansweredPrompt(rows[index]!) || failed(rows[index]!))) {
    index -= 1
  }
  const prompt = rows[index]
  if (prompt?.role !== 'user') {
    return undefined
  }
  // Read lazily: while a reply streams its row is the newest, so a caller's scan never runs.
  const answered = typeof liveTurnAnswered === 'function' ? liveTurnAnswered() : liveTurnAnswered
  return answered ? undefined : prompt
}

/** The live turn has text, reasoning or a tool. Its rows needn't sit together in draw order, so this reads every row:
 *  callers compute it once per saved-rows change, never per streamed frame. */
export function nativeChatLiveTurnAnswered(
  rows: readonly Pick<NativeChatMessage, 'role'>[],
  key: string | undefined,
  turnKeys: readonly (string | undefined)[]
): boolean {
  return (
    key !== undefined &&
    rows.some((row, at) => turnKeys[at] === key && NATIVE_CHAT_OUTPUT_ROLES.has(row.role))
  )
}

function skipsUnansweredPrompt(row: Pick<NativeChatMessage, 'role' | 'unsent' | 'pendingSend'>) {
  return row.role === 'system' || row.unsent === true || row.pendingSend === 'queued'
}
