import { normalizeNativeChatTaskList } from './native-chat-task-list'
import type { NativeChatToolCallBlock } from '../../native-chat-types'
import type { NativeChatTaskList } from './native-chat-task-list'
import type { NativeChatMessage } from '../../native-chat-types'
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

/** The plan docked above the composer: the list as of the last accepted update, gone once emptied. */
export function nativeChatDockedTaskList(
  messages: readonly NativeChatMessage[],
  seed?: NativeChatTaskSeedList | null
): NativeChatTaskList | null {
  const list = latestNativeChatTaskList(messages, seed)
  return list && list.tasks.length > 0 ? list : null
}
