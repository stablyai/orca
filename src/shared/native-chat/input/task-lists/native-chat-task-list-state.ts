import { normalizeNativeChatTaskList, type NativeChatTaskList } from './native-chat-task-list'
import type { NativeChatMessage, NativeChatToolCallBlock } from '../../native-chat-types'
import { pairToolBlocks } from '../../tools/native-chat-tool-pairs'

const snapshots = new WeakMap<NativeChatMessage, NativeChatTaskList[]>()
// Folding copies messages but keeps their blocks, so the list keeps its identity until the plan changes.
const callSnapshots = new WeakMap<NativeChatToolCallBlock, NativeChatTaskList | null>()

function callSnapshot(call: NativeChatToolCallBlock): NativeChatTaskList | null {
  if (!callSnapshots.has(call)) {
    callSnapshots.set(call, normalizeNativeChatTaskList(call.name, call.input))
  }
  return callSnapshots.get(call) ?? null
}

function messageSnapshots(message: NativeChatMessage): NativeChatTaskList[] {
  const cached = snapshots.get(message)
  if (cached) {
    return cached
  }
  const lists: NativeChatTaskList[] = []
  if (message.role === 'assistant') {
    for (const { call, result } of pairToolBlocks(message.blocks)) {
      if (!call || call.state === 'failed' || result?.isError) {
        continue
      }
      const snapshot = callSnapshot(call)
      if (snapshot) {
        lists.push(snapshot)
      }
    }
  }
  snapshots.set(message, lists)
  return lists
}

/** The plan docked above the composer: the latest accepted snapshot, gone once it is emptied. */
export function nativeChatDockedTaskList(
  messages: readonly NativeChatMessage[]
): NativeChatTaskList | null {
  const removed = new Set<string>()
  for (let index = messages.length - 1; index >= 0; index--) {
    const lists = messageSnapshots(messages[index])
    for (let i = lists.length - 1; i >= 0; i--) {
      const list = lists[i]
      if (list.removed && list.planId) {
        removed.add(list.planId)
        continue
      }
      if (list.planId && removed.has(list.planId)) {
        continue
      }
      return list.tasks.length ? list : null
    }
  }
  return null
}
