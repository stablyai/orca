// What a running turn is doing at its live end, read from its newest rows.

import { agentJournalItemSubagentId } from '#shared/agent-session/journal/agent-session-journal-producer'
import { isAgentSessionReplyBoundary } from '../../agent-session/journal/agent-session-reply-boundary'
import type {
  NativeChatBlock,
  NativeChatMessage,
  NativeChatToolCallBlock
} from '../native-chat-types'
import { CODEX_ASYNC_QUESTION_TOOL } from '../input/questions/codex-async-question-input'
import { isNativeChatThought } from '../transcript/row-content/native-chat-narration'
import { deriveNativeChatRowContent } from '../transcript/row-content/native-chat-row-content'
import { drawsOnlyQuietMarker } from '../transcript/turns/native-chat-quiet-turns'
import { NATIVE_CHAT_STREAMING_ID } from '../transcript/streaming/native-chat-streaming'
import type { AgentSessionTurnActivity } from '../../agent-session/agent-session-wire'
import {
  describeNativeChatActiveTurnLabel,
  NATIVE_CHAT_COMPACTING_ACTIVITY
} from '../transcript/turns/native-chat-turn-status'
import { openStatelessCalls, pairToolBlocks } from './native-chat-tool-pairs'

/** `reply`: words that may still grow are the newest thing. `running`: a call is, of the subagent
 *  `agentId` if any. `quiet`: neither, one pause since the step `id` ended or, with none before them,
 *  since its first thought; `startedAt` is the host's time for that, when it sent one. `thoughts` are
 *  that pause's rows, oldest first: the live line stands for them all. */
export type NativeChatLiveTail =
  | { kind: 'reply' }
  | { kind: 'running'; id: string; call: NativeChatToolCallBlock; agentId: string | null }
  | { kind: 'quiet'; id?: string; startedAt?: number; thoughts: readonly number[] }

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
  let agentId: string | null = null
  const thoughts: number[] = []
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
    if (isNativeChatThought(row)) {
      if (!lastStep) {
        thoughts.unshift(index)
      }
      newest = false
      continue
    }
    const { runningCall, hasStatelessCall, tools, hasText, hasImages } = deriveNativeChatRowContent(
      row.blocks
    )
    const last = tools.at(-1)
    const endsOnText =
      hasText && (!last || row.blocks.findLast(({ type }) => type !== 'image-ref')?.type === 'text')
    // A silent turn's marker is its end, so Thinking does not come back under it.
    if (newest && endsOnText && (replyMayGrow(row) || drawsOnlyQuietMarker(row))) {
      return { kind: 'reply' }
    }
    if (note && !endsOnText) {
      break
    }
    if (runningCall) {
      const id = runningCall.callId ?? row.id
      return { kind: 'running', id, call: runningCall, agentId: agentJournalItemSubagentId(row) }
    }
    if (note?.startedAt) {
      note.startedAt = Math.max(note.startedAt, row.completedAt ?? 0)
    }
    if (last && !(newest && endsOnText)) {
      lastStep ??= { id: ('callId' in last && last.callId) || `${row.id}:${tools.length}` }
    }
    if (hasStatelessCall || row.unpairedToolResults) {
      agentId = agentJournalItemSubagentId(row)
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
    return { kind: 'running', id: open.callId ?? lastStep!.id, call: open, agentId }
  }
  const first = rows[thoughts[0] ?? -1]
  lastStep ??= first && { id: first.id, startedAt: first.timestamp ?? undefined }
  return { kind: 'quiet', ...lastStep, thoughts }
}

/** Codex's own pause, as its host words it. */
function isWaitActivity(text: string): boolean {
  return /^Waiting( for \d|$)/.test(text)
}

/** Codex leaves an item's words up after it ends, and each item draws a row of its own: only what
 *  holds up the turn, or the headline of a thought still open, says anything more. `thinking` walks
 *  the turn, so it is asked only where the answer matters. */
export function codexActivityStands(
  { retry, text }: AgentSessionTurnActivity,
  thinking: () => boolean
): boolean {
  return (
    retry !== undefined ||
    text === NATIVE_CHAT_COMPACTING_ACTIVITY ||
    isWaitActivity(text) ||
    (text !== 'Thinking through the request' && thinking())
  )
}

/** Nothing is drawn below a running call or a growing reply, except what stops or holds up the turn.
 *  A timed wait is a step of its own, so it shows below text whose end is unknown. */
export function nativeChatLiveLineYields(
  line: Parameters<typeof describeNativeChatActiveTurnLabel>[0],
  tail: NativeChatLiveTail
): boolean {
  if (tail.kind === 'quiet') {
    return false
  }
  const label = describeNativeChatActiveTurnLabel(line)
  if (label.source === 'activity') {
    return tail.kind === 'running' || !isWaitActivity(label.text)
  }
  return label.source === 'status' && label.key !== 'stopping'
}

/** Host milliseconds each finished thought is said to last, by row id. */
export type NativeChatThoughtTimes = ReadonlyMap<string, number>

/** "Thought for" counts what "Thinking for" did: from the end of the text above to the agent's next
 *  row. Notices and a person's messages stand between without ending a pause. */
export function nativeChatThoughtTimes(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[]
): NativeChatThoughtTimes {
  const times = new Map<string, number>()
  let open: { id: string; key: string | undefined; start: number; end: number } | undefined
  let text: { key: string | undefined; end: number } | undefined
  for (const [index, row] of rows.entries()) {
    if (row.role === 'system' || row.role === 'user') {
      continue
    }
    const { id, timestamp, completedAt } = row
    const key = turnKeys[index]
    if (open && open.key === key && timestamp !== null) {
      times.set(open.id, Math.max(open.end, timestamp) - open.start)
    }
    open = undefined
    if (isNativeChatThought(row)) {
      if (timestamp !== null && completedAt !== undefined) {
        const start = text && text.key === key ? Math.min(timestamp, text.end) : timestamp
        open = { id, key, start, end: completedAt }
        times.set(id, completedAt - start)
      }
      text = undefined
      continue
    }
    const endsOnText = row.blocks.at(-1)?.type === 'text' && completedAt !== undefined
    text = endsOnText ? { key, end: completedAt } : undefined
  }
  return times
}
