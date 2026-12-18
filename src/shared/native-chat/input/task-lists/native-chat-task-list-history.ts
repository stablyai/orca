import {
  nativeChatTaskListTool,
  type NativeChatTaskList,
  type NativeChatTaskListTool
} from './native-chat-task-list'
import { removedTaskListPlanId } from './native-chat-task-list-frames'
import { nativeChatTaskListFromCall } from './native-chat-task-list-state'
import type {
  NativeChatBlock,
  NativeChatMessage,
  NativeChatToolCallBlock
} from '../../native-chat-types'
import { pairToolBlocks } from '../../tools/native-chat-tool-pairs'

export type NativeChatTaskListPredecessors = Partial<
  Record<NativeChatTaskListTool, NativeChatToolCallBlock>
>
export type NativeChatTaskListRow = { list: NativeChatTaskList; previous?: NativeChatTaskList }

function taskListFromCall(call: NativeChatToolCallBlock): NativeChatTaskList | null {
  return call.state === 'failed' ? null : nativeChatTaskListFromCall(call)
}

function planKey(tool: NativeChatTaskListTool, list: NativeChatTaskList): string {
  return list.planId ? `plan:${list.planId}` : tool
}

type AcceptedTaskCall = {
  tool: NativeChatTaskListTool
  key: string
  call: NativeChatToolCallBlock
}
const acceptedTaskCalls = new WeakMap<NativeChatMessage, readonly AcceptedTaskCall[]>()

function taskCalls(message: NativeChatMessage): readonly AcceptedTaskCall[] {
  const cached = acceptedTaskCalls.get(message)
  if (cached) {
    return cached
  }
  const calls = pairToolBlocks(message.blocks).flatMap(({ call, result }) => {
    const tool = call && nativeChatTaskListTool(call.name)
    const list = call && tool && !result?.isError ? taskListFromCall(call) : null
    return call && tool && list ? [{ tool, key: planKey(tool, list), call }] : []
  })
  acceptedTaskCalls.set(message, calls)
  return calls
}

/** Store call identities so unchanged rows stay memoized, while prepends replace their context. */
export function nativeChatTaskListPredecessors(
  messages: readonly NativeChatMessage[]
): Map<string, NativeChatTaskListPredecessors> {
  const history = new Map<string, NativeChatTaskListPredecessors>()
  const previous: NativeChatTaskListPredecessors = {}
  const activeByKey = new Map<string, NativeChatToolCallBlock>()
  for (const message of messages) {
    const clearedPlanId = removedTaskListPlanId(message)
    if (clearedPlanId) {
      const key = `plan:${clearedPlanId}`
      if (previous.update_plan && previous.update_plan === activeByKey.get(key)) {
        delete previous.update_plan
      }
      activeByKey.delete(key)
      continue
    }
    if (message.role === 'user') {
      history.set(message.id, { ...previous })
      continue
    }
    const calls = taskCalls(message)
    const firstPlanCall = calls.find((call) => call.tool === 'update_plan')
    const rowPredecessors: NativeChatTaskListPredecessors = { ...previous }
    if (firstPlanCall) {
      rowPredecessors.update_plan = activeByKey.get(firstPlanCall.key)
    }
    history.set(message.id, rowPredecessors)
    for (const { tool, key, call } of calls) {
      previous[tool] = call
      activeByKey.set(key, call)
    }
  }
  return history
}

export function buildNativeChatTaskListRows(
  blocks: readonly NativeChatBlock[],
  predecessors: NativeChatTaskListPredecessors = {}
): {
  rows: Map<NativeChatBlock, NativeChatTaskListRow>
  consumedResults: Set<NativeChatBlock>
} {
  const rows = new Map<NativeChatBlock, NativeChatTaskListRow>()
  const consumedResults = new Set<NativeChatBlock>()
  const previous = new Map<string, NativeChatTaskList>()
  for (const call of Object.values(predecessors)) {
    if (!call) {
      continue
    }
    const tool = nativeChatTaskListTool(call.name)
    const list = taskListFromCall(call)
    if (tool && list) {
      previous.set(planKey(tool, list), list)
    }
  }
  for (const { call, result } of pairToolBlocks(blocks)) {
    if (!call || result?.isError) {
      continue
    }
    const tool = nativeChatTaskListTool(call.name)
    const list = taskListFromCall(call)
    if (!tool || !list) {
      continue
    }
    const key = planKey(tool, list)
    rows.set(call, { list, previous: previous.get(key) })
    previous.set(key, list)
    if (result) {
      consumedResults.add(result)
    }
  }
  return { rows, consumedResults }
}
