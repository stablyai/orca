// What a running turn is doing at its live end, read from its newest rows.

import { isAgentSessionReplyBoundary } from '../../agent-session/journal/agent-session-reply-boundary'
import type {
  NativeChatBlock,
  NativeChatMessage,
  NativeChatToolCallBlock
} from '../native-chat-types'
import { deriveNativeChatRowContent } from '../transcript/row-content/native-chat-row-content'
import { nativeChatRowWaitsElsewhere } from '../transcript/row-content/native-chat-live-line'
import { NATIVE_CHAT_STREAMING_ID } from '../transcript/streaming/native-chat-streaming'
import {
  describeNativeChatActiveTurnLabel,
  type NativeChatActiveTurnLabel
} from '../transcript/turns/native-chat-turn-status'
import { pairToolBlocks } from './native-chat-tool-pairs'

/** `reply`: words that may still grow are the newest thing. `running`: a call is. `quiet`: neither,
 *  since the step `id` ended (absent before the turn's first output); `startedAt` is the host's time
 *  for that, when it sent one. */
export type NativeChatLiveTail =
  | { kind: 'reply' }
  | { kind: 'running'; id: string; call: NativeChatToolCallBlock }
  | { kind: 'quiet'; id?: string; startedAt?: number }

// The newest block of a run whose calls had all ended: a later read stops there. Calls never restart.
const endedThrough = new WeakSet<NativeChatBlock>()

/** A transcript holds only whole messages; a journal's reply grows until its agent ends it. */
function replyMayGrow(row: NativeChatMessage): boolean {
  return row.journalRevision === undefined
    ? row.id === NATIVE_CHAT_STREAMING_ID
    : row.state !== 'completed'
}

/** Reads back over the live turn's last run, only as far as the last block it saw end. */
export function nativeChatLiveTail(
  rows: readonly NativeChatMessage[],
  inLiveTurn: (index: number) => boolean
): NativeChatLiveTail {
  const tools: NativeChatBlock[] = []
  let lastStep: { id: string; startedAt?: number } | undefined
  let firstThought: NativeChatMessage | undefined
  let newest = true
  let hasUntypedCall = false
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!
    if (isAgentSessionReplyBoundary(row)) {
      lastStep ??= { id: row.id }
      break
    }
    if (nativeChatRowWaitsElsewhere(row)) {
      continue
    }
    if (row.role === 'user') {
      newest = false
      continue
    }
    if (!inLiveTurn(index)) {
      break
    }
    if (row.role === 'reasoning') {
      newest = false
      firstThought = row
      continue
    }
    const content = deriveNativeChatRowContent(row.blocks)
    const endsOnText =
      content.hasText && row.blocks.findLast(({ type }) => type !== 'image-ref')?.type === 'text'
    if (newest && endsOnText && replyMayGrow(row)) {
      return { kind: 'reply' }
    }
    let reachedEnded = false
    for (let at = content.tools.length - 1; at >= 0 && !reachedEnded; at -= 1) {
      const block = content.tools[at]!
      const id = ('callId' in block && block.callId) || `${row.id}:${at}`
      if (block.type === 'tool-call' && block.state === 'running') {
        return { kind: 'running', id, call: block }
      }
      lastStep ??= { id }
      reachedEnded = endedThrough.has(block)
      if (!reachedEnded) {
        tools.push(block)
        hasUntypedCall ||= block.type === 'tool-call' && block.state === undefined
      }
    }
    if (reachedEnded) {
      break
    }
    if (content.hasText || content.hasImages) {
      lastStep ??= { id: row.id, startedAt: row.completedAt }
      break
    }
    newest = false
  }
  // Only a call with no state of its own runs until its result arrives, here or in a later row.
  const open = hasUntypedCall
    ? pairToolBlocks(tools.toReversed()).findLast(
        ({ call, result }) => call !== undefined && call.state === undefined && !result
      )?.call
    : undefined
  if (open) {
    return { kind: 'running', id: open.callId ?? lastStep!.id, call: open }
  }
  if (tools[0]) {
    endedThrough.add(tools[0])
  }
  lastStep ??= firstThought && {
    id: firstThought.id,
    startedAt: firstThought.timestamp ?? undefined
  }
  return { kind: 'quiet', ...lastStep }
}

/** Nothing is drawn below a running call or a growing reply, except what stops or holds up the turn. */
export function nativeChatLiveLineYields(
  line: Parameters<typeof describeNativeChatActiveTurnLabel>[0],
  tail: NativeChatLiveTail
): boolean {
  if (tail.kind === 'quiet' || (tail.kind === 'reply' && line.thinking)) {
    return false
  }
  const label: NativeChatActiveTurnLabel = describeNativeChatActiveTurnLabel(line)
  return label.source === 'activity' || (label.source === 'status' && label.key !== 'stopping')
}
