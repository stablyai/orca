// What a running turn is doing at its live end, read from its newest rows.

import type {
  NativeChatBlock,
  NativeChatMessage,
  NativeChatToolCallBlock
} from '../native-chat-types'
import { deriveNativeChatRowContent } from '../transcript/row-content/native-chat-row-content'
import { nativeChatRowWaitsElsewhere } from '../transcript/row-content/native-chat-live-line'
import {
  describeNativeChatActiveTurnLabel,
  type NativeChatActiveTurnLabel
} from '../transcript/turns/native-chat-turn-status'
import { pairToolBlocks } from './native-chat-tool-pairs'

/** The newest call still running; one with no lifecycle runs until its result arrives. */
export function nativeChatRunningCall(
  blocks: readonly NativeChatBlock[]
): NativeChatToolCallBlock | undefined {
  return pairToolBlocks(blocks).findLast(
    ({ call, result }) =>
      call !== undefined &&
      (call.state === 'running' || (call.state === undefined && result === undefined))
  )?.call
}

/** Null for a call whose start no host recorded, as in a terminal-backed chat. */
export function nativeChatCallStartedAt(call: NativeChatToolCallBlock): number | null {
  return 'startedAt' in call && typeof call.startedAt === 'number' ? call.startedAt : null
}

/** `reply`: its words are the newest thing. `running`: a call is. `quiet`: neither. */
export type NativeChatLiveTail = 'reply' | 'running' | 'quiet'

/** Reads back only to the words above the live turn's last run, never the whole chat. */
export function nativeChatLiveTail(
  rows: readonly NativeChatMessage[],
  inLiveTurn: (index: number) => boolean
): NativeChatLiveTail {
  let newest = true
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!
    if (nativeChatRowWaitsElsewhere(row)) {
      continue
    }
    if (row.role === 'user' || row.role === 'reasoning') {
      newest = false
      continue
    }
    if (!inLiveTurn(index)) {
      return 'quiet'
    }
    const last = row.blocks.findLast((block) => block.type !== 'image-ref')
    if (newest && last?.type === 'text') {
      return 'reply'
    }
    const { tools, hasText, hasImages } = deriveNativeChatRowContent(row.blocks)
    if (tools.length > 0 && nativeChatRunningCall(tools)) {
      return 'running'
    }
    if (hasText || hasImages) {
      return 'quiet'
    }
    newest = false
  }
  return 'quiet'
}

/** Nothing is drawn below a running call or a growing reply, except what stops or holds up the turn. */
export function nativeChatLiveLineYields(
  line: Parameters<typeof describeNativeChatActiveTurnLabel>[0],
  tail: NativeChatLiveTail
): boolean {
  if (tail === 'quiet' || (tail === 'reply' && line.thinking)) {
    return false
  }
  const label: NativeChatActiveTurnLabel = describeNativeChatActiveTurnLabel(line)
  return label.source === 'activity' || (label.source === 'status' && label.key !== 'stopping')
}
