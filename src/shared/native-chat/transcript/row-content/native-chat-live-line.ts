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

/** From Send until the turn's first text, reasoning or tool: the newest row is still the person's. */
export function nativeChatLiveLineWaitingFor(
  agentName: string,
  input: {
    shownRows: readonly Pick<NativeChatMessage, 'role'>[]
    thinking: boolean
    activityText?: string | null
  }
): string | null {
  if (input.thinking || input.activityText?.trim()) {
    return null
  }
  return input.shownRows.at(-1)?.role === 'user' ? agentName : null
}
