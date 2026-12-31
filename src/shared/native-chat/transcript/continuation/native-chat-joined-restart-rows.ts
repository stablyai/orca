import type { NativeChatMessage, NativeChatTextBlock } from '#shared/native-chat/native-chat-types'
import {
  noteRevisedInPlace,
  revisedInPlace
} from '#shared/agent-session/view/revised-in-place-lists'
import {
  AGENT_SESSION_RESTART_CONTINUATION_NOTE,
  AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE as REFUSED,
  AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE as NOT_CONNECTED
} from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '#shared/agent-session/journal/agent-session-turn-notice'
import { isStructuredAgentSessionStartFailureRow as isStartFail } from '../../../agent-session/failures/structured-agent-session-start-failure-row-key'
import { readWholeAgentSessionFailureFact as readFact } from '../../../agent-session/failures/agent-session-failure'
import { isJoinableStartFailureFact as isJoinable } from '../../../agent-session/failures/agent-session-start-notice-words'

type Rows = {
  messages: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
}

/** A drawn-only mark on a stop whose "asked to continue" note was folded into it; never stored. */
export function isContinuedStop(block: NativeChatTextBlock): boolean {
  return 'restartContinued' in block
}

export const joinedRestartFailure = (b: NativeChatTextBlock) =>
  'restartFailure' in b ? readFact(b.restartFailure) : undefined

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

const isRefused = (m?: NativeChatMessage) => {
  const b = soleSystemBlock(m)
  return Boolean(b && !b.failure && !b.orcaStop && (b.text === REFUSED || b.text === NOT_CONNECTED))
}

const isFailure = (m?: NativeChatMessage) => {
  const b = soleSystemBlock(m)
  const f = b && !b.orcaStop ? readFact(b.failure) : undefined
  return Boolean(
    f && !m?.answersUnsent && m?.answersRestartContinuation && isStartFail(m.id) && isJoinable(f)
  )
}

// One joined row per stop, so its drawn row keeps its identity across transcript updates.
const joinedStops = new WeakMap<
  NativeChatMessage,
  { out: true | NativeChatTextBlock; row: NativeChatMessage }
>()

function joinedStop(
  message: NativeChatMessage,
  out: true | NativeChatTextBlock = true
): NativeChatMessage {
  const known = joinedStops.get(message)
  if (known?.out === out) {
    return known.row
  }
  const joined: NativeChatMessage = {
    ...message,
    blocks: message.blocks.map((block) =>
      block.type === 'text' && block.orcaStop
        ? out === true
          ? { ...block, restartContinued: true }
          : {
              ...block,
              restartFailure: out.failure,
              providerFrame: block.providerFrame ?? out.providerFrame
            }
        : block
    )
  }
  joinedStops.set(message, { out, row: joined })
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
      [revision.from[index], rows.messages[index]].some(
        (row) => isStop(row) || isContinuedNote(row) || isFailure(row) || isRefused(row)
      )
    )
  ) {
    return null
  }
  if (prior.dropped.length === 0) {
    joinedRows.set(rows.messages, { ...prior, joined: rows })
    return rows
  }
  const messages = prior.joined.messages.slice()
  const d = prior.dropped
  const positions = revision.at.map((index) => {
    let lo = 0
    let hi = d.length
    if (index <= d[hi - 1]!) {
      while (lo < hi) {
        const m = (lo + hi) >>> 1
        if (d[m]! < index) {
          lo = m + 1
        } else {
          hi = m
        }
      }
      hi = lo
    }
    const position = index - hi
    messages[position] = rows.messages[index]!
    return position
  })
  noteRevisedInPlace(messages, prior.joined.messages, positions)
  const joined = { messages, turnKeys: prior.joined.turnKeys }
  joinedRows.set(rows.messages, { ...prior, joined })
  return joined
}

/** Orca's stop and its "asked the agent to continue" note are one event, so they draw as one row. */
export function withJoinedRestartRows(rows: Rows): Rows {
  const revised = revisedJoin(rows)
  if (revised) {
    return revised
  }
  const { messages: ms, turnKeys: tk } = rows
  const dropped: number[] = []
  const out = new Map<number, true | NativeChatTextBlock>()
  const ok = (i: number, j: number) => {
    const m = ms[j]
    const s = soleSystemBlock(ms[i])?.orcaStop?.turnItemId ?? ms[i]!.turnItemId
    return Boolean(
      m && (!tk[i] || !tk[j] || tk[i] === tk[j]) && !(s && m.turnItemId && m.turnItemId !== s)
    )
  }
  for (let i = 0; i < ms.length; i += 1) {
    const a = isStop(ms[i]) && ok(i, i + 1) ? ms[i + 1] : undefined
    if (!a) {
      continue
    }
    if (isContinuedNote(a)) {
      dropped.push(i + 1)
      out.set(i, true)
      i += 1
      continue
    }
    const b = ok(i, i + 2) ? ms[i + 2] : undefined
    const f1 = isFailure(a)
    const k = a.answersRestartContinuation
    const tri =
      Boolean(k && b?.answersRestartContinuation === k) &&
      ((f1 && isRefused(b)) || (isRefused(a) && isFailure(b)))
    const c = ms[i + 3]
    if (tri && !isFailure(c) && !isRefused(c) && !isContinuedNote(c)) {
      dropped.push(i + 1, i + 2)
      out.set(i, soleSystemBlock(f1 ? a : b)!)
      i += 2
    } else if (!tri && f1 && !isContinuedNote(ms[i + 2]) && !isFailure(ms[i + 2])) {
      dropped.push(i + 1)
      out.set(i, soleSystemBlock(a)!)
      i += 1
    }
  }
  const notes = new Set(dropped)
  const joined =
    dropped.length === 0
      ? rows
      : {
          messages: rows.messages.flatMap((message, index) =>
            notes.has(index)
              ? []
              : [out.has(index) ? joinedStop(message, out.get(index)!) : message]
          ),
          turnKeys: rows.turnKeys.filter((_, index) => !notes.has(index))
        }
  joinedRows.set(rows.messages, { turnKeys: rows.turnKeys, joined, dropped })
  return joined
}
