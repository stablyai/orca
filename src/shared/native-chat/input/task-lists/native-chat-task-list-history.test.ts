import { expect, it } from 'vitest'
import type { NativeChatMessage, NativeChatToolCallBlock } from '../../native-chat-types'
import {
  buildNativeChatTaskListRows,
  nativeChatTaskListPredecessors
} from './native-chat-task-list-history'

function steps(title: string, planId?: string): NativeChatToolCallBlock {
  return { type: 'tool-call', name: 'update_steps', input: { planId, steps: [{ title }] } }
}

it('compares interleaved plans with their own history across messages and within a tool run', () => {
  const original = [steps('First A', 'A'), steps('First unscoped'), steps('First B', 'B')]
  const updates = [
    steps('Second A', 'A'),
    steps('Second B', 'B'),
    steps('Third A', 'A'),
    steps('Second unscoped')
  ]
  const messages: NativeChatMessage[] = [original, updates].map((blocks, index) => ({
    id: String(index),
    role: 'assistant',
    source: 'transcript',
    timestamp: index,
    blocks
  }))
  const history = nativeChatTaskListPredecessors(messages)
  const { rows } = buildNativeChatTaskListRows(updates, history.get('1'))
  expect(updates.map((call) => rows.get(call)?.previous?.tasks[0].content)).toEqual([
    'First A',
    'First B',
    'Second A',
    'First unscoped'
  ])
})

it('preserves pre-run predecessors when a work run starts with a non-task message', () => {
  const preRun = steps('Prior A', 'A')
  const read: NativeChatToolCallBlock = { type: 'tool-call', name: 'Read', input: { path: 'a.ts' } }
  const memberUpdate = steps('Updated A', 'A')
  const messages: NativeChatMessage[] = [[preRun], [read], [memberUpdate]].map((blocks, index) => ({
    id: `m-${index}`,
    role: 'assistant',
    source: 'transcript',
    timestamp: index,
    blocks
  }))
  const history = nativeChatTaskListPredecessors(messages)
  const { rows } = buildNativeChatTaskListRows([read, memberUpdate], history.get('m-1'))
  expect(rows.get(memberUpdate)?.previous?.tasks[0].content).toBe('Prior A')
})

it('keeps the first snapshot in a work run without a predecessor when no pre-run history exists', () => {
  const first = steps('First A', 'A')
  const second = steps('Second A', 'A')
  const messages: NativeChatMessage[] = [[first], [second]].map((blocks, index) => ({
    id: `m-${index}`,
    role: 'assistant',
    source: 'transcript',
    timestamp: index,
    blocks
  }))
  const history = nativeChatTaskListPredecessors(messages)
  const { rows } = buildNativeChatTaskListRows([first, second], history.get('m-0'))
  expect(rows.get(first)?.previous).toBeUndefined()
  expect(rows.get(second)?.previous?.tasks[0].content).toBe('First A')
})
