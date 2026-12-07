import { nativeChatTaskListTool, type NativeChatTaskList } from './native-chat-task-list'
import { removedTaskListPlanId } from './native-chat-task-list-frames'
import { nativeChatTaskListFromCall } from './native-chat-task-list-state'
import type {
  NativeChatBlock,
  NativeChatMessage,
  NativeChatToolCallBlock
} from '../../native-chat-types'
import { pairToolBlocks } from '../../tools/native-chat-tool-pairs'

export type NativeChatTaskListPredecessors = ReadonlyMap<
  NativeChatToolCallBlock,
  NativeChatTaskList
>
export const EMPTY_TASK_LIST_PREDECESSORS: NativeChatTaskListPredecessors = new Map()
export type NativeChatTaskListRow = { list: NativeChatTaskList; previous?: NativeChatTaskList }

type AcceptedTaskCall = { key: string; call: NativeChatToolCallBlock; list: NativeChatTaskList }
type RowEntry = readonly [NativeChatToolCallBlock, NativeChatTaskList]

function acceptedCall(call: NativeChatToolCallBlock): AcceptedTaskCall | null {
  if (call.state === 'failed') {
    return null
  }
  const list = nativeChatTaskListFromCall(call)
  const key = list
    ? list.planId
      ? `plan:${list.planId}`
      : nativeChatTaskListTool(call.name)
    : null
  return list && key ? { key, call, list } : null
}

const acceptedTaskCalls = new WeakMap<NativeChatMessage, readonly AcceptedTaskCall[]>()

function taskCalls(message: NativeChatMessage): readonly AcceptedTaskCall[] {
  const cached = acceptedTaskCalls.get(message)
  if (cached) {
    return cached
  }
  const calls =
    message.role === 'user'
      ? []
      : pairToolBlocks(message.blocks).flatMap(({ call, result }) => {
          const accepted = call && !result?.isError ? acceptedCall(call) : null
          return accepted ? [accepted] : []
        })
  acceptedTaskCalls.set(message, calls)
  return calls
}

// Intern by call+list identity so recreated message wrappers keep identical Map references.
const rowMaps = new WeakMap<
  NativeChatToolCallBlock,
  { entries: readonly RowEntry[]; map: NativeChatTaskListPredecessors }
>()

function internRowMap(entries: readonly RowEntry[]): NativeChatTaskListPredecessors {
  const firstCall = entries[0]![0]
  const cached = rowMaps.get(firstCall)
  if (
    cached &&
    cached.entries.length === entries.length &&
    cached.entries.every(([call, list], i) => call === entries[i]![0] && list === entries[i]![1])
  ) {
    return cached.map
  }
  const map: NativeChatTaskListPredecessors = new Map(entries)
  rowMaps.set(firstCall, { entries, map })
  return map
}

const computedHistories = new WeakSet<ReadonlyMap<string, NativeChatTaskListPredecessors>>()

/** O(N) predecessor map per message id with stable Map identities across message-wrapper rebuilds. */
export function nativeChatTaskListPredecessors(
  messages: readonly NativeChatMessage[]
): Map<string, NativeChatTaskListPredecessors> {
  const history = new Map<string, NativeChatTaskListPredecessors>()
  computedHistories.add(history)
  const active = new Map<string, NativeChatTaskList>()
  for (const message of messages) {
    const clearedPlanId = removedTaskListPlanId(message)
    if (clearedPlanId) {
      active.delete(`plan:${clearedPlanId}`)
      continue
    }
    if (message.role === 'user') {
      continue
    }
    const calls = taskCalls(message)
    if (calls.length === 0) {
      continue
    }
    let entries: RowEntry[] | null = null
    for (const { key, call, list } of calls) {
      const previous = active.get(key)
      if (previous) {
        ;(entries ??= []).push([call, previous])
      }
      active.set(key, list)
    }
    if (entries) {
      history.set(message.id, internRowMap(entries))
    }
  }
  return history
}

const workRunMergeCache = new WeakMap<
  NativeChatTaskListPredecessors,
  { parts: readonly NativeChatTaskListPredecessors[]; merged: NativeChatTaskListPredecessors }
>()

/** O(M) stable combined per-call predecessor map for a single message or a collapsed work run. */
export function workRunTaskListPredecessors(
  workRun: readonly NativeChatMessage[] | undefined,
  message: NativeChatMessage,
  history: ReadonlyMap<string, NativeChatTaskListPredecessors>
): NativeChatTaskListPredecessors | undefined {
  // Uncomputed maps (e.g. bot group turns passing `new Map()`) fall back to local intra-row tracking.
  if (!computedHistories.has(history)) {
    return undefined
  }
  if (!workRun) {
    return history.get(message.id) ?? EMPTY_TASK_LIST_PREDECESSORS
  }
  const parts: NativeChatTaskListPredecessors[] = []
  for (const member of workRun) {
    const map = history.get(member.id)
    if (map && map.size > 0) {
      parts.push(map)
    }
  }
  if (parts.length <= 1) {
    return parts[0] ?? EMPTY_TASK_LIST_PREDECESSORS
  }
  const first = parts[0]!
  const cached = workRunMergeCache.get(first)
  if (
    cached &&
    cached.parts.length === parts.length &&
    cached.parts.every((part, i) => part === parts[i])
  ) {
    return cached.merged
  }
  const merged = new Map<NativeChatToolCallBlock, NativeChatTaskList>()
  for (const part of parts) {
    for (const [call, list] of part) {
      merged.set(call, list)
    }
  }
  workRunMergeCache.set(first, { parts, merged })
  return merged
}

export function buildNativeChatTaskListRows(
  blocks: readonly NativeChatBlock[],
  predecessors?: NativeChatTaskListPredecessors
): {
  rows: Map<NativeChatBlock, NativeChatTaskListRow>
  consumedResults: Set<NativeChatBlock>
} {
  const rows = new Map<NativeChatBlock, NativeChatTaskListRow>()
  const consumedResults = new Set<NativeChatBlock>()
  const localPrevious = predecessors ? null : new Map<string, NativeChatTaskList>()
  for (const { call, result } of pairToolBlocks(blocks)) {
    const accepted = call && !result?.isError ? acceptedCall(call) : null
    if (!call || !accepted) {
      continue
    }
    rows.set(call, {
      list: accepted.list,
      previous: predecessors ? predecessors.get(call) : localPrevious!.get(accepted.key)
    })
    localPrevious?.set(accepted.key, accepted.list)
    if (result) {
      consumedResults.add(result)
    }
  }
  return { rows, consumedResults }
}
