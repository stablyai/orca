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

type DockedTaskListMatch = {
  list: NativeChatTaskList
  messageIndex: number
}

function isTurnOpeningUserMessage(message: NativeChatMessage): boolean {
  return message.role === 'user' && message.steers !== true && message.unsent !== true
}

function dockedTaskListMatch(
  messages: readonly NativeChatMessage[],
  turnKeys?: readonly (string | undefined)[]
): DockedTaskListMatch | null {
  const activeTurnKey = turnKeys?.findLast((key) => key !== undefined)
  const removed = new Set<string>()
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    const turnKey = turnKeys?.[index]
    // Keep same-turn steers and rejected/unsent rows from clearing the dock; only a genuine new turn detaches it.
    if (turnKeys && activeTurnKey !== undefined) {
      if (turnKey !== undefined && turnKey !== activeTurnKey) {
        return null
      }
      if (turnKey === undefined && isTurnOpeningUserMessage(message)) {
        return null
      }
    } else if (isTurnOpeningUserMessage(message)) {
      return null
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
      return list.tasks.length > 0 ? { list, messageIndex: index } : null
    }
  }
  return null
}

/** The latest non-empty, non-removed task list across the whole conversation (e.g. for provider handoff). */
export function nativeChatLatestTaskList(
  messages: readonly NativeChatMessage[]
): NativeChatTaskList | null {
  const removed = new Set<string>()
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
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
      if (running && list.tasks.length === 0) {
        continue
      }
      return list.tasks.length > 0 ? list : null
    }
  }
  return null
}

/** The plan docked above the composer: the latest active snapshot in the current turn, gone once emptied, removed, or superseded by a newer turn. */
export function nativeChatDockedTaskList(
  messages: readonly NativeChatMessage[],
  turnKeys?: readonly (string | undefined)[]
): NativeChatTaskList | null {
  return dockedTaskListMatch(messages, turnKeys)?.list ?? null
}

/**
 * Latest task-list snapshot anchored to the end of each non-docked turn so task lists from
 * earlier turns follow their originating turn instead of remaining pinned above the composer.
 */
export function nativeChatTurnTaskLists(
  messages: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[]
): ReadonlyMap<string, NativeChatTaskList> {
  const docked = dockedTaskListMatch(messages, turnKeys)
  const dockedTurnKey = docked !== null ? turnKeys[docked.messageIndex] : undefined
  const removedByTurn = new Map<string, Set<string>>()
  const seenTurns = new Set<string>()
  const byTurn = new Map<string, NativeChatTaskList>()
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    const turnKey = turnKeys[index]
    if (turnKey === undefined) {
      continue
    }
    const clearedPlanId = removedTaskListPlanId(message)
    if (clearedPlanId) {
      let removed = removedByTurn.get(turnKey)
      if (!removed) {
        removed = new Set<string>()
        removedByTurn.set(turnKey, removed)
      }
      removed.add(clearedPlanId)
      continue
    }
    if (seenTurns.has(turnKey)) {
      continue
    }
    const removed = removedByTurn.get(turnKey)
    const entries = messageSnapshots(message)
    for (let i = entries.length - 1; i >= 0; i--) {
      const { list, running } = entries[i]!
      if (list.planId && removed?.has(list.planId)) {
        continue
      }
      if (running && list.tasks.length === 0) {
        continue
      }
      seenTurns.add(turnKey)
      if (list.tasks.length > 0 && turnKey !== dockedTurnKey) {
        byTurn.set(turnKey, list)
      }
      break
    }
  }
  return byTurn
}
