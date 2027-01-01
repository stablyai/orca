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
const acceptedTaskCalls = new WeakMap<NativeChatMessage, readonly AcceptedTaskCall[] | null>()

function taskCalls(message: NativeChatMessage): readonly AcceptedTaskCall[] | null {
  const cached = acceptedTaskCalls.get(message)
  if (cached !== undefined) {
    return cached
  }
  if (message.blocks.length === 1 && message.blocks[0]!.type !== 'tool-call') {
    acceptedTaskCalls.set(message, null)
    return null
  }
  let calls: AcceptedTaskCall[] | null = null
  const pairs = pairToolBlocks(message.blocks)
  for (let i = 0; i < pairs.length; i++) {
    const { call, result } = pairs[i]!
    const tool = call && nativeChatTaskListTool(call.name)
    const list = call && tool && !result?.isError ? taskListFromCall(call) : null
    if (call && tool && list) {
      calls ??= []
      calls.push({ tool, key: planKey(tool, list), call })
    }
  }
  acceptedTaskCalls.set(message, calls)
  return calls
}

const NO_PREDECESSORS: ReadonlyMap<string, NativeChatTaskListPredecessors> = new Map()

/** Store call identities so unchanged rows stay memoized, while prepends replace their context. */
export function nativeChatTaskListPredecessors(
  messages: readonly NativeChatMessage[]
): ReadonlyMap<string, Readonly<NativeChatTaskListPredecessors>> {
  let history: Map<string, NativeChatTaskListPredecessors> | undefined
  let snapshot: NativeChatTaskListPredecessors | undefined
  const previous: NativeChatTaskListPredecessors = {}
  const activeByKey = new Map<string, NativeChatToolCallBlock>()
  for (const message of messages) {
    const first = message.blocks[0]
    if (first?.type === 'text' && first.harnessSwitch) {
      const { fromAgent, toAgent } = first.harnessSwitch
      if ((fromAgent === 'dsh') !== (toAgent === 'dsh')) {
        delete previous.todowrite
        snapshot = undefined
      }
    }
    const clearedPlanId = removedTaskListPlanId(message)
    if (clearedPlanId) {
      const key = `plan:${clearedPlanId}`
      if (previous.update_plan && previous.update_plan === activeByKey.get(key)) {
        snapshot = undefined
        delete previous.update_plan
      }
      activeByKey.delete(key)
      continue
    }
    const calls = message.role === 'user' ? null : taskCalls(message)
    if (!calls) {
      // Rows before the first task need no entry. Later rows can share the same calls.
      if (history) {
        snapshot ??= { ...previous }
        history.set(message.id, snapshot)
      }
      continue
    }
    const rowPredecessors: NativeChatTaskListPredecessors = { ...previous }
    for (let i = 0; i < calls.length; i++) {
      const { tool, key } = calls[i]!
      if (tool === 'update_plan') {
        rowPredecessors.update_plan = activeByKey.get(key)
        break
      }
    }
    snapshot = undefined
    history ??= new Map()
    history.set(message.id, rowPredecessors)
    for (let i = 0; i < calls.length; i++) {
      const { tool, key, call } = calls[i]!
      previous[tool] = call
      activeByKey.set(key, call)
    }
  }
  return history ?? NO_PREDECESSORS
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
    if (tool && list && !call.taskInputShortened) {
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
    if (call.taskInputShortened) {
      previous.delete(key)
      if (!list.tasks.length) {
        continue
      }
      rows.set(call, { list })
    } else {
      rows.set(call, { list, previous: previous.get(key) })
      previous.set(key, list)
    }
    if (result) {
      consumedResults.add(result)
    }
  }
  return { rows, consumedResults }
}
