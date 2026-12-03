// Desktop/mobile share live-line visibility and disclosed reasoning so its block row hides exactly while the line presents it.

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
  /** The agent the turn still waits on: nothing of its reply has arrived since the person's message. */
  waitingFor: string | null
  /** The open block the line discloses; its row draws nothing meanwhile. */
  reasoning: NativeChatLiveReasoning | null
}

export function nativeChatLiveLine(input: {
  /** The running turn's tail is the activity line: nothing (a prompt the reader owes) replaces it. */
  draws: boolean
  thinking: boolean
  stopping?: boolean
  activityText?: string | null
  waitingFor?: string | null
  messages: readonly NativeChatMessage[]
  inLiveWorkingTurn: (index: number) => boolean
}): NativeChatLiveLine | null {
  if (!input.draws) {
    return null
  }
  const stopping = input.stopping === true
  return {
    thinking: input.thinking,
    stopping,
    activityText: input.activityText ?? null,
    waitingFor: input.waitingFor ?? null,
    // Rows never say "Thinking", so the line discloses only while it is the one that does.
    reasoning:
      input.thinking && !stopping
        ? selectNativeChatLiveReasoning(input.messages, input.inLiveWorkingTurn)
        : null
  }
}

const NATIVE_CHAT_OUTPUT_ROLES: ReadonlySet<NativeChatMessage['role']> = new Set([
  'assistant',
  'tool',
  'reasoning'
])

/** The person's newest message while nothing has answered it: system notes and sends that wait elsewhere don't count. */
export function nativeChatUnansweredPrompt<
  T extends Pick<NativeChatMessage, 'role' | 'unsent' | 'pendingSend'>
>(
  rows: readonly T[],
  liveTurn?: { key: string | undefined; turnKeys: readonly (string | undefined)[] },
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
  // A message queued behind a turn that already answered is not what the line waits on.
  return liveTurn?.key !== undefined && liveTurnAnswered(rows, liveTurn.key, liveTurn.turnKeys)
    ? undefined
    : prompt
}

/** Rows draw by turn, so the live turn sits at the tail (behind only sends waiting their own turn): scan just that. */
function liveTurnAnswered(
  rows: readonly Pick<NativeChatMessage, 'role'>[],
  key: string,
  turnKeys: readonly (string | undefined)[]
): boolean {
  let inLiveTurn = false
  for (let at = rows.length - 1; at >= 0; at -= 1) {
    const turnKey = turnKeys[at]
    if (turnKey === key) {
      inLiveTurn = true
      if (NATIVE_CHAT_OUTPUT_ROLES.has(rows[at]!.role)) {
        return true
      }
    } else if (
      turnKey !== undefined &&
      (inLiveTurn || NATIVE_CHAT_OUTPUT_ROLES.has(rows[at]!.role))
    ) {
      // Past the live turn: another turn's rows before it, or an older turn's output.
      return false
    }
  }
  return false
}

function skipsUnansweredPrompt(row: Pick<NativeChatMessage, 'role' | 'unsent' | 'pendingSend'>) {
  return row.role === 'system' || row.unsent === true || row.pendingSend === 'queued'
}
