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

type DockEntry = { list: NativeChatTaskList; running: boolean }
const snapshots = new WeakMap<NativeChatMessage, DockEntry[]>()

function messageSnapshots(message: NativeChatMessage): DockEntry[] {
  const cached = snapshots.get(message)
  if (cached) {
    return cached
  }
  const entries: DockEntry[] = []
  if (message.role === 'assistant') {
    for (const { call, result } of pairToolBlocks(message.blocks)) {
      if (!call || call.state === 'failed' || result?.isError) {
        continue
      }
      const list = nativeChatTaskListFromCall(call)
      if (list) {
        entries.push({ list, running: call.state === 'running' })
      }
    }
  }
  snapshots.set(message, entries)
  return entries
}

const finished = (list: NativeChatTaskList): boolean =>
  list.tasks.every(({ status }) => status !== 'pending' && status !== 'in_progress')

/** A send that starts its own turn: not a steer, a queued follow-up or a send that never went. */
function opensLaterTurn(
  message: NativeChatMessage,
  index: number,
  turnKeys: readonly (string | undefined)[] | undefined
): boolean {
  if (
    message.role !== 'user' ||
    message.steers ||
    message.queued ||
    message.pendingSend === 'queued' ||
    message.unsent ||
    message.stoppedBeforeStart ||
    message.awaitsRetry
  ) {
    return false
  }
  // Turn membership keys an opener to itself and a steer the running turn took in to that turn.
  return turnKeys === undefined || turnKeys[index] === message.id
}

/** The plan docked above the composer: the latest snapshot, gone once emptied or removed, and a
 *  finished one gone once a later turn starts. `turnKeys` (by index, when known) tells taken-in
 *  steers from new turns. */
export function nativeChatDockedTaskList(
  messages: readonly NativeChatMessage[],
  turnKeys?: readonly (string | undefined)[]
): NativeChatTaskList | null {
  const keys = turnKeys?.length === messages.length ? turnKeys : undefined
  const removed = new Set<string>()
  let laterTurn = false
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (!laterTurn && opensLaterTurn(message, index, keys)) {
      laterTurn = true
      continue
    }
    const clearedPlanId = removedTaskListPlanId(message)
    if (clearedPlanId) {
      removed.add(clearedPlanId)
      continue
    }
    const entries = messageSnapshots(message)
    for (let i = entries.length - 1; i >= 0; i--) {
      const { list, running } = entries[i]!
      if (list.planId && removed.has(list.planId)) {
        continue
      }
      // An in-flight empty snapshot (e.g. a call about to fail) must not flicker the dock off.
      if (running && list.tasks.length === 0) {
        continue
      }
      return list.tasks.length > 0 && !(laterTurn && finished(list)) ? list : null
    }
  }
  return null
}
