import { normalizeNativeChatTaskList, type NativeChatTaskList } from './native-chat-task-list'
import { removedTaskListPlanId } from './native-chat-task-list-frames'
import type { NativeChatMessage, NativeChatToolCallBlock } from '../../native-chat-types'
import { pairToolBlocks } from '../../tools/native-chat-tool-pairs'

// Folding copies messages but keeps their blocks, so each call normalizes once and keeps identity.
const callSnapshots = new WeakMap<NativeChatToolCallBlock, NativeChatTaskList | null>()

export function nativeChatTaskListFromCall(
  call: NativeChatToolCallBlock
): NativeChatTaskList | null {
  if (!callSnapshots.has(call)) {
    callSnapshots.set(call, normalizeNativeChatTaskList(call.name, call.input))
  }
  return callSnapshots.get(call) ?? null
}

type DockEntry = { list: NativeChatTaskList; running: boolean; id: string }
const snapshots = new WeakMap<NativeChatMessage, DockEntry[] | null>()

function messageSnapshots(message: NativeChatMessage): DockEntry[] | null {
  const cached = snapshots.get(message)
  if (cached !== undefined) {
    return cached
  }
  let entries: DockEntry[] | null = null
  if (message.role === 'assistant') {
    const pairs = pairToolBlocks(message.blocks)
    for (let index = 0; index < pairs.length; index++) {
      const { call, result } = pairs[index]!
      if (!call || call.state === 'failed' || result?.isError) {
        continue
      }
      const list = nativeChatTaskListFromCall(call)
      if (list) {
        entries ??= []
        entries.push({
          list,
          running: call.state === 'running',
          id: `${message.id}:${call.callId ?? index}`
        })
      }
    }
  }
  snapshots.set(message, entries)
  return entries
}

const finished = (list: NativeChatTaskList): boolean =>
  list.tasks.every(({ status }) => status !== 'pending' && status !== 'in_progress')

/** A recorded send that starts its own turn: not a steer, a queued follow-up, a send that never
 *  went, or an echo the host has yet to place in a turn. */
function opensLaterTurn(
  message: NativeChatMessage,
  index: number,
  turnKeys: readonly (string | undefined)[] | undefined
): boolean {
  if (
    message.role !== 'user' ||
    message.steers ||
    message.queued ||
    message.pendingSend ||
    message.deliveryState ||
    message.unsent ||
    message.stoppedBeforeStart ||
    message.awaitsRetry
  ) {
    return false
  }
  // Turn membership keys an opener to itself and a steer the running turn took in to that turn.
  return turnKeys === undefined || turnKeys[index] === message.id
}

type Snapshot = { list: NativeChatTaskList; afterLaterTurn: boolean; id: string }

function newestSnapshot(
  messages: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[] | undefined
): Snapshot | null {
  const keys = turnKeys?.length === messages.length ? turnKeys : undefined
  const removed = new Set<string>()
  let afterLaterTurn = false
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (!afterLaterTurn && opensLaterTurn(message, index, keys)) {
      afterLaterTurn = true
      continue
    }
    const clearedPlanId = removedTaskListPlanId(message)
    if (clearedPlanId) {
      removed.add(clearedPlanId)
      continue
    }
    const entries = messageSnapshots(message)
    if (!entries) {
      continue
    }
    for (let i = entries.length - 1; i >= 0; i--) {
      const { list, running, id } = entries[i]!
      if (list.planId && removed.has(list.planId)) {
        continue
      }
      // An in-flight empty snapshot (e.g. a call about to fail) must not flicker the dock off.
      if (running && list.tasks.length === 0) {
        continue
      }
      return list.tasks.length > 0 ? { list, afterLaterTurn, id } : null
    }
  }
  return null
}

export type NativeChatDockedTaskListSnapshot = { id: string; list: NativeChatTaskList }

/** The docked snapshot and the provider call that produced it, so a reader can dismiss just that one. */
export function nativeChatDockedTaskListSnapshot(
  messages: readonly NativeChatMessage[],
  turnKeys?: readonly (string | undefined)[]
): NativeChatDockedTaskListSnapshot | null {
  const snapshot = newestSnapshot(messages, turnKeys)
  return snapshot && !(snapshot.afterLaterTurn && finished(snapshot.list))
    ? { id: snapshot.id, list: snapshot.list }
    : null
}

/** The plan docked above the composer: the latest snapshot, gone once emptied or removed, and a
 *  finished one gone once a later turn starts. `turnKeys` (each row's turn, by index into
 *  `messages` in draw order) tells steers the agent took in from new turns. */
export function nativeChatDockedTaskList(
  messages: readonly NativeChatMessage[],
  turnKeys?: readonly (string | undefined)[]
): NativeChatTaskList | null {
  return nativeChatDockedTaskListSnapshot(messages, turnKeys)?.list ?? null
}

/** A finished plan depends on whether a later row opened a new turn or steered the current one. */
export function nativeChatDockedTaskListBeforeTurns(
  messages: readonly NativeChatMessage[]
): NativeChatTaskList | null | 'needs-turns' {
  const snapshot = newestSnapshot(messages, undefined)
  return snapshot && finished(snapshot.list) ? 'needs-turns' : (snapshot?.list ?? null)
}
