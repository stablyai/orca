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

/** The plan docked above the composer: the latest active snapshot, gone once emptied or removed. */
export function nativeChatDockedTaskList(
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
      // An in-flight empty snapshot (e.g. a call about to fail) must not flicker the dock off.
      if (running && list.tasks.length === 0) {
        continue
      }
      return list.tasks.length > 0 ? list : null
    }
  }
  return null
}
