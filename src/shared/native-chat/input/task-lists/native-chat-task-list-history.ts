import {
  nativeChatTaskListTool,
  normalizeNativeChatTaskList,
  type NativeChatTaskList
} from './native-chat-task-list'
import type {
  NativeChatBlock,
  NativeChatMessage,
  NativeChatToolCallBlock
} from '../../native-chat-types'
import { pairToolBlocks } from '../../tools/native-chat-tool-pairs'

export type NativeChatTaskListPredecessors = ReadonlyMap<string, NativeChatTaskList>
export type NativeChatTaskListRow = { list: NativeChatTaskList; previous?: NativeChatTaskList }

function snapshot(call: NativeChatToolCallBlock) {
  const tool = nativeChatTaskListTool(call.name)
  if (!tool || call.state === 'failed') {
    return null
  }
  const list = normalizeNativeChatTaskList(call.name, call.input)
  return list && { key: list.planId ? `plan:${list.planId}` : tool, list }
}

const emptyHistory: NativeChatTaskListPredecessors = new Map()
const historyUpdates = new WeakMap<
  NativeChatMessage,
  {
    before: NativeChatTaskListPredecessors
    after: NativeChatTaskListPredecessors
  }
>()

function historyAfter(message: NativeChatMessage, before: NativeChatTaskListPredecessors) {
  const cached = historyUpdates.get(message)
  if (cached?.before === before) {
    return cached.after
  }
  let updated: Map<string, NativeChatTaskList> | undefined
  if (message.role !== 'user') {
    for (const { call, result } of pairToolBlocks(message.blocks)) {
      const accepted = call && !result?.isError && snapshot(call)
      if (accepted) {
        updated ??= new Map(before)
        updated.set(accepted.key, accepted.list)
      }
    }
  }
  const after = updated ?? before
  historyUpdates.set(message, { before, after })
  return after
}

export function nativeChatTaskListPredecessors(
  messages: readonly NativeChatMessage[]
): Map<string, NativeChatTaskListPredecessors> {
  const history = new Map<string, NativeChatTaskListPredecessors>()
  let previous = emptyHistory
  for (const message of messages) {
    history.set(message.id, previous)
    previous = historyAfter(message, previous)
  }
  return history
}

export function buildNativeChatTaskListRows(
  blocks: readonly NativeChatBlock[],
  predecessors: NativeChatTaskListPredecessors = emptyHistory
): {
  rows: Map<NativeChatBlock, NativeChatTaskListRow>
  consumedResults: Set<NativeChatBlock>
} {
  const rows = new Map<NativeChatBlock, NativeChatTaskListRow>()
  const consumedResults = new Set<NativeChatBlock>()
  const previous = new Map<string, NativeChatTaskList>()
  for (const { call, result } of pairToolBlocks(blocks)) {
    if (!call || result?.isError) {
      continue
    }
    const accepted = snapshot(call)
    if (!accepted) {
      continue
    }
    const { key, list } = accepted
    rows.set(call, { list, previous: previous.get(key) ?? predecessors.get(key) })
    previous.set(key, list)
    if (result) {
      consumedResults.add(result)
    }
  }
  return { rows, consumedResults }
}
