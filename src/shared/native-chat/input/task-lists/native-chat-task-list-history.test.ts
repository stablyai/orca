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
