// What a running turn is doing at its live end, read from its newest rows.

import { isAgentSessionReplyBoundary } from '../../agent-session/journal/agent-session-reply-boundary'
import type {
  NativeChatBlock,
  NativeChatMessage,
  NativeChatToolCallBlock
} from '../native-chat-types'
import { CODEX_ASYNC_QUESTION_TOOL } from '../input/questions/codex-async-question-input'
import { deriveNativeChatRowContent } from '../transcript/row-content/native-chat-row-content'
import { NATIVE_CHAT_STREAMING_ID } from '../transcript/streaming/native-chat-streaming'
import {
  describeNativeChatActiveTurnLabel,
  type NativeChatActiveTurnLabel
} from '../transcript/turns/native-chat-turn-status'
import { isTimedWaitActivity } from '../transcript/turns/native-chat-turn-activity'
import { openStatelessCalls, pairToolBlocks } from './native-chat-tool-pairs'

/** `reply`: words that may still grow are the newest thing. `running`: a call is. `quiet`: neither,
 *  since the step `id` ended (absent before the turn's first output); `startedAt` is the host's time
 *  for that, when it sent one. */
export type NativeChatLiveTail =
  | { kind: 'reply' }
  | { kind: 'running'; id: string; call: NativeChatToolCallBlock }
  | { kind: 'quiet'; id?: string; startedAt?: number }

/** A transcript holds only whole messages; a journal's reply grows until its agent ends it. */
function replyMayGrow(row: NativeChatMessage): boolean {
  return row.journalRevision === undefined
    ? row.id === NATIVE_CHAT_STREAMING_ID
    : row.state !== 'completed'
}

/** Reads back over the live turn's last run, one row at a time; a row's content is already derived. */
export function nativeChatLiveTail(
  rows: readonly NativeChatMessage[],
  inLiveTurn: (index: number) => boolean
): NativeChatLiveTail {
  let lastStep: { id: string; startedAt?: number } | undefined
  let firstThought: NativeChatMessage | undefined
  let newest = true
  // Only a call with no state of its own runs until its result arrives, here or in a later row.
  const unresolved: NativeChatBlock[] = []
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!
    if (isAgentSessionReplyBoundary(row)) {
      lastStep ??= { id: row.id }
      break
    }
    // A system note, or a message the agent has not taken, ends nothing.
    if (
      row.role === 'system' ||
      row.unsent ||
      row.pendingSend === 'queued' ||
      row.deliveryState !== undefined
    ) {
      continue
    }
    // Codex can finish a note while the reply above it still grows: read on through text.
    const note = newest ? lastStep : undefined
    if (note && row.role !== 'assistant') {
      break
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
    const { runningCall, hasStatelessCall, tools, hasText, hasImages } = deriveNativeChatRowContent(
      row.blocks
    )
    const last = tools.at(-1)
    const endsOnText =
      hasText && (!last || row.blocks.findLast(({ type }) => type !== 'image-ref')?.type === 'text')
    if (newest && endsOnText && replyMayGrow(row)) {
      return { kind: 'reply' }
    }
    if (note && !endsOnText) {
      break
    }
    if (runningCall) {
      return { kind: 'running', id: runningCall.callId ?? row.id, call: runningCall }
    }
    if (note?.startedAt) {
      note.startedAt = Math.max(note.startedAt, row.completedAt ?? 0)
    }
    if (last && !(newest && endsOnText)) {
      lastStep ??= { id: ('callId' in last && last.callId) || `${row.id}:${tools.length}` }
    }
    if (hasStatelessCall || row.unpairedToolResults) {
      unresolved.unshift(...(hasStatelessCall ? openStatelessCalls(row.blocks) : row.blocks))
    }
    if (hasText || hasImages) {
      lastStep ??= { id: row.id, startedAt: row.completedAt }
      if (newest && endsOnText && !last) {
        continue
      }
      break
    }
    newest = false
  }
  const open = pairToolBlocks(unresolved).findLast(
    ({ call, result }) => call && !result && call.name !== CODEX_ASYNC_QUESTION_TOOL
  )?.call
  if (open) {
    return { kind: 'running', id: open.callId ?? lastStep!.id, call: open }
  }
  lastStep ??= firstThought && {
    id: firstThought.id,
    startedAt: firstThought.timestamp ?? undefined
  }
  return { kind: 'quiet', ...lastStep }
}

/** Nothing is drawn below a running call or a growing reply, except what stops or holds up the turn.
 *  A timed wait is a step of its own, so it shows below text whose end is unknown. */
export function nativeChatLiveLineYields(
  line: Parameters<typeof describeNativeChatActiveTurnLabel>[0],
  tail: NativeChatLiveTail
): boolean {
  if (tail.kind === 'quiet' || (tail.kind === 'reply' && line.thinking)) {
    return false
  }
  const label: NativeChatActiveTurnLabel = describeNativeChatActiveTurnLabel(line)
  if (label.source === 'activity') {
    return tail.kind === 'running' || !isTimedWaitActivity(label.text)
  }
  return label.source === 'status' && label.key !== 'stopping'
}
