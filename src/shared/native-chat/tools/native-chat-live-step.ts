// What a running turn is doing at its live end, read from its newest rows.

import { agentJournalItemSubagentId } from '#shared/agent-session/journal/agent-session-journal-producer'
import { isAgentSessionWakeupBoundary } from '../../agent-session/journal/agent-session-reply-boundary'
import {
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatMessage,
  type NativeChatToolCallBlock
} from '../native-chat-types'
import { CODEX_ASYNC_QUESTION_TOOL } from '../input/questions/codex-async-question-input'
import { isNativeChatThought } from '../transcript/row-content/native-chat-narration'
import {
  deriveNativeChatRowContent,
  nativeChatRowRendersContent,
  type NativeChatRowContent
} from '../transcript/row-content/native-chat-row-content'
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
 *  that pause's rows below the last message or notice, oldest first, or one still open above it: the
 *  live line stands for them. */
export type NativeChatLiveTail =
  | { kind: 'reply' }
  | { kind: 'running'; id: string; call: NativeChatToolCallBlock; agentId: string | null }
  | {
      kind: 'quiet'
      afterTool?: boolean
      /** The call that step ended with. */
      call?: NativeChatToolCallBlock
      id?: string
      startedAt?: number
      thoughts: readonly number[]
    }

/** A transcript holds only whole messages; a journal's reply grows until its agent ends it. */
function replyMayGrow(row: NativeChatMessage): boolean {
  return row.journalRevision === undefined
    ? row.id === NATIVE_CHAT_STREAMING_ID
    : row.state !== 'completed'
}

/** A system note, or a message the agent has not taken, ends nothing. */
function endsNoStep(row: NativeChatMessage): boolean {
  return (
    row.role === 'system' ||
    Boolean(row.unsent) ||
    row.pendingSend === 'queued' ||
    row.deliveryState !== undefined
  )
}

/** A thought below the last message or notice, or the newest one, still open above it. */
function liveLineStandsFor(
  thought: NativeChatMessage,
  parted: boolean,
  newer: readonly number[]
): boolean {
  return !parted || (newer.length === 0 && thought.state === 'running')
}

function endsOnText(
  { blocks }: NativeChatMessage,
  { hasText, tools }: NativeChatRowContent
): boolean {
  return (
    hasText &&
    (tools.length === 0 || blocks.findLast(({ type }) => type !== 'image-ref')?.type === 'text')
  )
}

/** The newest row's text is still the live end. A silent turn's marker is its end, so Thinking does
 *  not come back under it. */
function holdsLiveEnd(row: NativeChatMessage): boolean {
  return replyMayGrow(row) || drawsOnlyQuietMarker(row)
}

function lastToolStepId(row: NativeChatMessage, { tools }: NativeChatRowContent): string {
  const last = tools.at(-1)
  return (last && 'callId' in last && last.callId) || `${row.id}:${tools.length}`
}

/** Only a call with no state of its own runs until its result arrives, here or in a later row. */
function blocksToPairLater(
  { blocks, unpairedToolResults }: NativeChatMessage,
  { hasStatelessCall }: NativeChatRowContent
): readonly NativeChatBlock[] | undefined {
  if (hasStatelessCall) {
    return openStatelessCalls(blocks)
  }
  return unpairedToolResults ? blocks : undefined
}

/** The newest call without a result, from rows read newest first. */
function newestOpenCall(
  unresolved: readonly (readonly NativeChatBlock[])[]
): NativeChatToolCallBlock | undefined {
  return pairToolBlocks(unresolved.toReversed().flat()).findLast(
    ({ call, result }) => call && !result && call.name !== CODEX_ASYNC_QUESTION_TOOL
  )?.call
}

/** Reads back over the live turn's last run, one row at a time; a row's content is already derived. */
export function nativeChatLiveTail(
  rows: readonly NativeChatMessage[],
  inLiveTurn: (index: number) => boolean
): NativeChatLiveTail {
  let lastStep:
    | { id: string; afterTool?: boolean; call?: NativeChatToolCallBlock; startedAt?: number }
    | undefined
  let agentId: string | null = null
  const thoughts: number[] = []
  let opener: number | undefined
  let parted = false
  const openerStep = (): typeof lastStep => {
    const first = rows[opener ?? -1]
    return first && { id: first.id, startedAt: first.timestamp ?? undefined }
  }
  let newest = true
  const unresolved: (readonly NativeChatBlock[])[] = []
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!
    if (isAgentSessionWakeupBoundary(row)) {
      lastStep ??= { id: row.id }
      break
    }
    if (endsNoStep(row)) {
      parted ||= row.role === 'system' && nativeChatRowRendersContent(row.blocks)
      continue
    }
    // Codex can finish a note while the reply above it still grows: read on through text.
    const note = newest ? lastStep : undefined
    if (note && row.role !== 'assistant') {
      break
    }
    if (row.role === 'user') {
      newest = false
      parted = true
      // The thought that answers it counts for itself, even if the one before was never ended.
      lastStep ??= openerStep()
      continue
    }
    if (!inLiveTurn(index)) {
      break
    }
    if (isNativeChatThought(row)) {
      if (!lastStep) {
        opener = index
        if (liveLineStandsFor(row, parted, thoughts)) {
          thoughts.push(index)
        }
      }
      newest = false
      continue
    }
    const content = deriveNativeChatRowContent(row.blocks)
    const { runningCall, hasText, hasImages } = content
    const hasTools = content.tools.length > 0
    const textLast = endsOnText(row, content)
    if (newest && textLast && holdsLiveEnd(row)) {
      return { kind: 'reply' }
    }
    if (note && !textLast) {
      break
    }
    if (runningCall) {
      const id = runningCall.callId ?? row.id
      return { kind: 'running', id, call: runningCall, agentId: agentJournalItemSubagentId(row) }
    }
    if (note?.startedAt) {
      note.startedAt = Math.max(note.startedAt, row.completedAt ?? 0)
    }
    if (hasTools && !(newest && textLast)) {
      // Overlapping tools can end out of row order; the pause starts at the latest end.
      if (lastStep?.afterTool && lastStep.startedAt !== undefined) {
        lastStep.startedAt = Math.max(lastStep.startedAt, row.completedAt ?? 0)
      }
      lastStep ??= {
        id: lastToolStepId(row, content),
        afterTool: true,
        call: row.blocks.findLast(isToolCallBlock),
        startedAt: row.completedAt
      }
    }
    const toPairLater = blocksToPairLater(row, content)
    if (toPairLater) {
      agentId = agentJournalItemSubagentId(row)
      unresolved.push(toPairLater)
    }
    if (hasText || hasImages) {
      lastStep ??= { id: row.id, startedAt: row.completedAt }
      if (newest && textLast && !hasTools) {
        continue
      }
      break
    }
    newest = false
  }
  const open = newestOpenCall(unresolved)
  if (open) {
    return { kind: 'running', id: open.callId ?? lastStep!.id, call: open, agentId }
  }
  lastStep ??= openerStep()
  return { kind: 'quiet', ...lastStep, thoughts: thoughts.toReversed() }
}

/** Codex's own pause, as its host words it. */
function isWaitActivity(text: string): boolean {
  return /^Waiting( for \d|$)/.test(text)
}

/** Activity words beside an open thought are its headline, unless they say what holds up the turn. */
export function isNativeChatThoughtHeadline(
  thinking: boolean,
  text: string | null | undefined
): text is string {
  return (
    thinking && Boolean(text) && text !== NATIVE_CHAT_COMPACTING_ACTIVITY && !isWaitActivity(text!)
  )
}

/** Codex leaves an item's words up after it ends, and each item draws a row of its own: only what
 *  holds up the turn, or the headline of a thought still open, says anything more. `thinking` walks
 *  the turn, so it is asked only where the answer matters. */
export function codexActivityStands(
  { retry, text, mcpProgressCallId }: AgentSessionTurnActivity,
  thinking: () => boolean
): boolean {
  return (
    retry !== undefined ||
    mcpProgressCallId !== undefined ||
    text === NATIVE_CHAT_COMPACTING_ACTIVITY ||
    isWaitActivity(text) ||
    (text !== 'Thinking through the request' && thinking())
  )
}

/** Nothing is drawn below a running call or a growing reply, except what stops or holds up the turn.
 *  A timed wait is a step of its own, so it shows below text whose end is unknown. */
export function nativeChatLiveLineYields(
  line: Parameters<typeof describeNativeChatActiveTurnLabel>[0] & { mcpProgressCallId?: string },
  tail: NativeChatLiveTail
): boolean {
  if (line.mcpProgressCallId && !line.stopping && !line.retry) {
    return (
      tail.kind !== 'running' ||
      tail.agentId !== null ||
      tail.call.callId !== line.mcpProgressCallId
    )
  }
  if (tail.kind === 'quiet') {
    return false
  }
  const label = describeNativeChatActiveTurnLabel(line)
  if (label.source === 'activity') {
    return tail.kind === 'running' || !isWaitActivity(label.text)
  }
  return label.source === 'status' && label.key !== 'stopping'
}
