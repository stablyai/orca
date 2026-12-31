import type { NativeChatMessage, NativeChatTextBlock } from '../../native-chat-types'
import {
  noteRevisedInPlace,
  revisedInPlace
} from '../../../agent-session/view/revised-in-place-lists'
import {
  AGENT_SESSION_RESTART_CONTINUATION_NOTE,
  AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE,
  AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE
} from '../../../agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../agent-session/journal/agent-session-turn-notice'
import { isStructuredAgentSessionStartFailureRow } from '../../../agent-session/failures/structured-agent-session-start-failure-row-key'
import { readWholeAgentSessionFailureFact } from '../../../agent-session/failures/agent-session-failure'
import { isJoinableStartFailureFact } from '../../../agent-session/failures/agent-session-start-notice-words'

type Rows = {
  messages: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
}

/** A drawn-only mark on a stop whose "asked to continue" note was folded into it; never stored. */
export function isContinuedStop(block: NativeChatTextBlock): boolean {
  return 'restartContinued' in block
}

const joinedFailureBlocks = new WeakMap<NativeChatTextBlock, NativeChatTextBlock>()

/** The failed-restart start block folded into this stop block, if any; never stored. */
export function joinedRestartFailure(block: NativeChatTextBlock): NativeChatTextBlock | undefined {
  return joinedFailureBlocks.get(block)
}

function soleSystemBlock(message: NativeChatMessage | undefined) {
  const block =
    message?.role === 'system' && message.blocks.length === 1 ? message.blocks[0] : undefined
  return block?.type === 'text' ? block : undefined
}

/** A stop for a move draws no row of its own, so its note stays one. */
function isStop(message: NativeChatMessage | undefined): boolean {
  const stop = soleSystemBlock(message)?.orcaStop
  return stop !== undefined && stop.cause !== 'move'
}

function isContinuedNote(message: NativeChatMessage | undefined): boolean {
  const block = soleSystemBlock(message)
  return (
    block?.text === AGENT_SESSION_RESTART_CONTINUATION_NOTE &&
    !block.failure &&
    !block.orcaStop &&
    !block.providerFrame &&
    (block.tone === undefined || block.tone === 'notice') &&
    (block.presentation === undefined ||
      block.presentation === AGENT_SESSION_TURN_NOTICE_PRESENTATION)
  )
}

function isRefusedRestartNote(message: NativeChatMessage | undefined): boolean {
  const block = soleSystemBlock(message)
  return (
    (block?.text === AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE ||
      block?.text === AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE) &&
    !block.failure &&
    !block.orcaStop &&
    !block.providerFrame &&
    (block.tone === undefined || block.tone === 'error' || block.tone === 'warning') &&
    (block.presentation === undefined ||
      block.presentation === AGENT_SESSION_TURN_NOTICE_PRESENTATION)
  )
}

function isRestartStartFailure(message: NativeChatMessage | undefined): boolean {
  const block = soleSystemBlock(message)
  const fact = block && readWholeAgentSessionFailureFact(block.failure)
  return (
    message !== undefined &&
    block !== undefined &&
    !block.orcaStop &&
    message.answersUnsent === undefined &&
    message.answersRestartContinuation !== undefined &&
    isStructuredAgentSessionStartFailureRow(message.id) &&
    fact !== undefined &&
    isJoinableStartFailureFact(fact)
  )
}

function isJoinRelevant(row: NativeChatMessage | undefined): boolean {
  return (
    isStop(row) || isContinuedNote(row) || isRestartStartFailure(row) || isRefusedRestartNote(row)
  )
}

function compatibleScope(
  stop: NativeChatMessage,
  stopTurn: string | undefined,
  other: NativeChatMessage,
  otherTurn: string | undefined
): boolean {
  if (stopTurn && otherTurn && stopTurn !== otherTurn) {
    return false
  }
  const stopTurnItemId = soleSystemBlock(stop)?.orcaStop?.turnItemId ?? stop.turnItemId
  return !(stopTurnItemId && other.turnItemId && other.turnItemId !== stopTurnItemId)
}

// One joined row per stop, so its drawn row keeps its identity across transcript updates.
const joinedStops = new WeakMap<NativeChatMessage, NativeChatMessage>()

function joinedStop(message: NativeChatMessage): NativeChatMessage {
  const known = joinedStops.get(message)
  if (known) {
    return known
  }
  const joined: NativeChatMessage = {
    ...message,
    blocks: message.blocks.map((block) =>
      block.type === 'text' && block.orcaStop ? { ...block, restartContinued: true } : block
    )
  }
  joinedStops.set(message, joined)
  return joined
}

const failedStops = new WeakMap<
  NativeChatMessage,
  WeakMap<NativeChatTextBlock, NativeChatMessage>
>()

function failedStop(message: NativeChatMessage, failure: NativeChatTextBlock): NativeChatMessage {
  let byFailure = failedStops.get(message)
  const known = byFailure?.get(failure)
  if (known) {
    return known
  }
  const joined: NativeChatMessage = {
    ...message,
    blocks: message.blocks.map((block) => {
      if (block.type !== 'text' || !block.orcaStop) {
        return block
      }
      const next: NativeChatTextBlock = { ...block }
      joinedFailureBlocks.set(next, failure)
      return next
    })
  }
  ;(byFailure ?? (failedStops.set(message, (byFailure = new WeakMap())), byFailure)).set(
    failure,
    joined
  )
  return joined
}

// Per list: the turn keys it was joined with, the result, and the dropped notes' indexes in order.
const joinedRows = new WeakMap<
  readonly NativeChatMessage[],
  { turnKeys: Rows['turnKeys']; joined: Rows; dropped: readonly number[] }
>()

/** A streaming reply revises rows in place; replacing just those avoids a pass over history. */
function revisedJoin(rows: Rows): Rows | null {
  const revision = revisedInPlace(rows.messages)
  const prior = revision && joinedRows.get(revision.from)
  if (
    !revision ||
    !prior ||
    prior.turnKeys !== rows.turnKeys ||
    revision.at.some((index) =>
      [revision.from[index], rows.messages[index]].some((row) => isJoinRelevant(row))
    )
  ) {
    return null
  }
  if (prior.dropped.length === 0) {
    joinedRows.set(rows.messages, { ...prior, joined: rows })
    return rows
  }
  const messages = prior.joined.messages.slice()
  const positions = revision.at.map((index) => {
    const position = index - prior.dropped.filter((dropped) => dropped < index).length
    messages[position] = rows.messages[index]!
    return position
  })
  noteRevisedInPlace(messages, prior.joined.messages, positions)
  const joined = { messages, turnKeys: prior.joined.turnKeys }
  joinedRows.set(rows.messages, { ...prior, joined })
  return joined
}

/** Orca's stop and its restart outcome are one event, so they draw as one row. */
export function withJoinedRestartRows(rows: Rows): Rows {
  const revised = revisedJoin(rows)
  if (revised) {
    return revised
  }
  const dropped: number[] = []
  const replacements = new Map<number, NativeChatMessage>()
  const ok = (stop: NativeChatMessage, stopTurn: string | undefined, idx: number) =>
    idx < rows.messages.length &&
    compatibleScope(stop, stopTurn, rows.messages[idx]!, rows.turnKeys[idx])
  const extra = (row: NativeChatMessage | undefined) =>
    isRestartStartFailure(row) || isRefusedRestartNote(row) || isContinuedNote(row)
  for (let i = 0; i < rows.messages.length; i += 1) {
    const stop = rows.messages[i]!
    if (!isStop(stop)) {
      continue
    }
    const stopTurn = rows.turnKeys[i]
    const next = rows.messages[i + 1]
    const second = rows.messages[i + 2]
    if (ok(stop, stopTurn, i + 1) && isContinuedNote(next)) {
      dropped.push(i + 1)
      replacements.set(i, joinedStop(stop))
      i += 1
    } else if (ok(stop, stopTurn, i + 1) && isRestartStartFailure(next)) {
      if (isContinuedNote(second) || isRestartStartFailure(second)) {
        continue
      }
      if (ok(stop, stopTurn, i + 2) && isRefusedRestartNote(second)) {
        if (extra(rows.messages[i + 3])) {
          continue
        }
        dropped.push(i + 1, i + 2)
        replacements.set(i, failedStop(stop, soleSystemBlock(next)!))
        i += 2
      } else {
        dropped.push(i + 1)
        replacements.set(i, failedStop(stop, soleSystemBlock(next)!))
        i += 1
      }
    } else if (
      ok(stop, stopTurn, i + 1) &&
      isRefusedRestartNote(next) &&
      ok(stop, stopTurn, i + 2) &&
      isRestartStartFailure(second) &&
      !extra(rows.messages[i + 3])
    ) {
      dropped.push(i + 1, i + 2)
      replacements.set(i, failedStop(stop, soleSystemBlock(second)!))
      i += 2
    }
  }
  const notes = new Set(dropped)
  const joined =
    dropped.length === 0
      ? rows
      : {
          messages: rows.messages.flatMap((message, index) =>
            notes.has(index) ? [] : [replacements.get(index) ?? message]
          ),
          turnKeys:
            rows.turnKeys.length === rows.messages.length
              ? rows.turnKeys.filter((_, index) => !notes.has(index))
              : rows.turnKeys
        }
  joinedRows.set(rows.messages, { turnKeys: rows.turnKeys, joined, dropped })
  return joined
}
