import { normalizeNativeChatTaskList, type NativeChatTaskList } from './native-chat-task-list'
import { pairToolBlocks } from '../../tools/native-chat-tool-pairs'
import { removedTaskListPlanId } from './native-chat-task-list-frames'
import type { NativeChatMessage, NativeChatToolCallBlock } from '../../native-chat-types'
import { latestNativeChatTaskList } from '../native-chat-task-seed'
import type { NativeChatTaskSeedList } from '../native-chat-claude-task-updates'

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
const snapshots = new WeakMap<NativeChatMessage, DockEntry[] | null>()

function messageSnapshots(message: NativeChatMessage): DockEntry[] | null {
  const cached = snapshots.get(message)
  if (cached !== undefined) {
    return cached
  }
  let entries: DockEntry[] | null = null
  if (message.role === 'assistant') {
    for (const { call, result } of pairToolBlocks(message.blocks)) {
      if (!call || call.state === 'failed' || result?.isError) {
        continue
      }
      const list = nativeChatTaskListFromCall(call)
      if (list) {
        entries ??= []
        entries.push({ list, running: call.state === 'running' })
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

type Snapshot = { list: NativeChatTaskList; afterLaterTurn: boolean }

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
      const { list, running } = entries[i]!
      if (list.planId && removed.has(list.planId)) {
        continue
      }
      // An in-flight empty snapshot (e.g. a call about to fail) must not flicker the dock off.
      if (running && list.tasks.length === 0) {
        continue
      }
      return list.tasks.length > 0 ? { list, afterLaterTurn } : null
    }
  }
  return null
}

function isTaskSeedList(
  value: readonly (string | undefined)[] | NativeChatTaskSeedList | null | undefined
): value is NativeChatTaskSeedList {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The plan docked above the composer: the latest snapshot, gone once emptied or removed, and a
 *  finished one gone once a later turn starts. `turnKeys` (each row's turn, by index into
 *  `messages` in draw order) tells steers the agent took in from new turns. */
export function nativeChatDockedTaskList(
  messages: readonly NativeChatMessage[],
  turnKeysOrSeed?: readonly (string | undefined)[] | NativeChatTaskSeedList | null,
  seedArg?: NativeChatTaskSeedList | null
): NativeChatTaskList | null {
  const turnKeys = Array.isArray(turnKeysOrSeed) ? turnKeysOrSeed : undefined
  const seed =
    seedArg !== undefined ? seedArg : isTaskSeedList(turnKeysOrSeed) ? turnKeysOrSeed : undefined
  const snapshot = newestSnapshot(messages, turnKeys)
  if (snapshot) {
    return snapshot.afterLaterTurn && finished(snapshot.list) ? null : snapshot.list
  }
  const fromBook = latestNativeChatTaskList(messages, seed)
  return fromBook && fromBook.tasks.length > 0 ? fromBook : null
}

/** Only a finished newest list depends on which turns later rows belong to. */
export function nativeChatDockedTaskListNeedsTurns(
  messages: readonly NativeChatMessage[]
): boolean {
  const snapshot = newestSnapshot(messages, undefined)
  return snapshot !== null && finished(snapshot.list)
}
