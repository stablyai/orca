// Desktop/mobile share live-line visibility and disclosed reasoning so its block row hides exactly while the line presents it.

import type { AgentSessionTurnRetryActivity } from '../../../agent-session/agent-session-wire'
import type { NativeChatLiveReasoning } from './native-chat-reasoning-row'
import type { NativeChatMessage } from '../../native-chat-types'

export type NativeChatLiveLine = {
  /** The turn is reasoning now; the label reads "Thinking" unless activity text outranks it. */
  thinking: boolean
  /** The person's Stop is ending the turn: the label reads "Stopping…" and discloses no block. */
  stopping: boolean
  activityText: string | null
  /** Structured provider retry state when the model provider is being retried. */
  retry?: AgentSessionTurnRetryActivity | null
  /** The agent the turn still waits on: nothing of its reply has arrived since the person's message. */
  waitingFor: string | null
  /** That agent has not taken the message yet: the line reads "Sending to" it, not "Waiting for". */
  delivering?: boolean
  /** The open block the line discloses; its row draws nothing meanwhile. */
  reasoning: NativeChatLiveReasoning | null
  /** When its step began, where the line shows a clock. */
  startedAt?: number | null
  /** When its turn ended, on a line that only fades out: its clock stands. */
  endedAt?: number
  /** No line, only the room a working turn keeps for one. */
  space?: true
}

export const NATIVE_CHAT_LIVE_LINE_SPACE: NativeChatLiveLine = {
  thinking: true,
  stopping: false,
  activityText: null,
  waitingFor: null,
  reasoning: null,
  space: true
}

export function nativeChatLiveLine(input: {
  /** The running turn's tail is the activity line: nothing (a prompt the reader owes) replaces it. */
  draws: boolean
  thinking: boolean
  stopping?: boolean
  activityText?: string | null
  retry?: AgentSessionTurnRetryActivity | null
  waitingFor?: string | null
  delivering?: boolean
  startedAt?: number | null
  /** Too early to draw the pause: the line keeps its room and its thoughts. */
  space?: boolean
  /** The thoughts the line stands for; read only where it discloses them. */
  reasoning: () => NativeChatLiveReasoning | null
}): NativeChatLiveLine | null {
  if (!input.draws) {
    return null
  }
  const stopping = input.stopping === true
  const retry = input.retry ?? null
  return {
    thinking: input.thinking,
    stopping,
    activityText: input.activityText ?? null,
    retry,
    waitingFor: input.waitingFor ?? null,
    ...(input.delivering ? { delivering: true } : {}),
    ...(input.startedAt === undefined ? {} : { startedAt: input.startedAt }),
    ...(input.space && !stopping && retry === null && !input.waitingFor ? { space: true } : {}),
    // What stops or holds up the turn stands alone, except as the headline of a thought still open.
    reasoning:
      !stopping && retry === null && (input.thinking || !input.activityText)
        ? input.reasoning()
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

/** Where the live turn's output starts and ends, or -1: a reply still held back is no answer only
 *  while it is both. */
export function nativeChatLiveTurnOutput(
  rows: readonly Pick<NativeChatMessage, 'role'>[],
  key: string | undefined,
  turnKeys: readonly (string | undefined)[]
): { first: number; last: number } {
  const isOutput = (row: Pick<NativeChatMessage, 'role'>, at: number): boolean =>
    turnKeys[at] === key && NATIVE_CHAT_OUTPUT_ROLES.has(row.role)
  const first = key === undefined ? -1 : rows.findIndex(isOutput)
  return { first, last: first === -1 ? -1 : rows.findLastIndex(isOutput) }
}

function skipsUnansweredPrompt(row: Pick<NativeChatMessage, 'role' | 'unsent' | 'pendingSend'>) {
  return row.role === 'system' || row.unsent === true || row.pendingSend === 'queued'
}
