import { normalizeNativeChatTaskList, type NativeChatTaskList } from './native-chat-task-list'
import { removedTaskListPlanId } from './native-chat-task-list-frames'
import type { NativeChatMessage, NativeChatToolCallBlock } from '../../native-chat-types'
import { pairToolBlocks } from '../../tools/native-chat-tool-pairs'
import { opensWithoutAsking } from '../../transcript/turns/native-chat-turn-opened-without-asking'

// Folding copies messages but keeps their blocks, so each call normalizes once and keeps identity.
const callSnapshots = new WeakMap<NativeChatToolCallBlock, NativeChatTaskList | null>()

export function nativeChatTaskListFromCall(
  call: NativeChatToolCallBlock
): NativeChatTaskList | null {
  if (!callSnapshots.has(call)) {
    const list = normalizeNativeChatTaskList(call.name, call.input)
    // A validated snapshot that no longer fits still supersedes the previous plan.
    callSnapshots.set(call, list ?? (call.taskInputShortened ? { tasks: [] } : null))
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

// An unfinished list hides once a person has opened this many turns without a newer update.
const STALE_AFTER_ASKED_TURNS = 3

type Snapshot = { list: NativeChatTaskList; afterLaterTurn: boolean; stale: boolean }

function newestSnapshot(
  messages: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[] | undefined
): Snapshot | null {
  const keys = turnKeys?.length === messages.length ? turnKeys : undefined
  const removed = new Set<string>()
  let afterLaterTurn = false
  let askedTurns = 0
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (askedTurns < STALE_AFTER_ASKED_TURNS && opensLaterTurn(message, index, keys)) {
      afterLaterTurn = true
      // Terminal transcripts have no journal position, nor a way to tell steers or typed mail apart.
      if (message.journalPosition && !message.restartContinuation && !opensWithoutAsking(message)) {
        askedTurns++
      }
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
      const stale = askedTurns === STALE_AFTER_ASKED_TURNS
      return list.tasks.length > 0 ? { list, afterLaterTurn, stale } : null
    }
  }
  return null
}

const finishedEarlier = ({ list, afterLaterTurn }: Snapshot): boolean =>
  afterLaterTurn && finished(list)

/** The latest plan, however old while unfinished: gone once emptied or removed, and a finished one
 *  gone once a later turn starts. */
export function nativeChatLatestTaskList(
  messages: readonly NativeChatMessage[]
): NativeChatTaskList | null {
  const snapshot = newestSnapshot(messages, undefined)
  return snapshot && !finishedEarlier(snapshot) ? snapshot.list : null
}

/** The plan docked above the composer: the latest one until it goes stale. `turnKeys` (each row's
 *  turn, by index into `messages` in draw order) tells steers the agent took in from new turns. */
export function nativeChatDockedTaskList(
  messages: readonly NativeChatMessage[],
  turnKeys?: readonly (string | undefined)[]
): NativeChatTaskList | null {
  const snapshot = newestSnapshot(messages, turnKeys)
  return snapshot && !snapshot.stale && !finishedEarlier(snapshot) ? snapshot.list : null
}

/** A finished or stale plan depends on whether later rows opened new turns or steered the current one. */
export function nativeChatDockedTaskListBeforeTurns(
  messages: readonly NativeChatMessage[]
): NativeChatTaskList | null | 'needs-turns' {
  const snapshot = newestSnapshot(messages, undefined)
  return snapshot && (snapshot.stale || finished(snapshot.list))
    ? 'needs-turns'
    : (snapshot?.list ?? null)
}
