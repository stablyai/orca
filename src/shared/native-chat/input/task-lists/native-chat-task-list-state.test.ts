import { expect, it } from 'vitest'
import type { NativeChatMessage, NativeChatToolCallBlock } from '../../native-chat-types'
import {
  nativeChatDockedTaskList,
  nativeChatDockedTaskListSnapshot
} from './native-chat-task-list-state'

const msg = (
  id: string,
  role: NativeChatMessage['role'],
  blocks: NativeChatMessage['blocks']
): NativeChatMessage => ({ id, role, source: 'transcript', timestamp: 1, blocks })

function stepCall(id: string, callId: string, status: string): NativeChatMessage {
  const call: NativeChatToolCallBlock = {
    type: 'tool-call',
    name: 'update_steps',
    callId,
    input: {
      steps: [
        { title: 'A', status },
        { title: 'B', status: 'pending' }
      ]
    },
    state: 'completed'
  }
  return msg(id, 'assistant', [call])
}

it('keeps a snapshot identity stable until a later task call replaces it', () => {
  const first = stepCall('m1', 'call-1', 'in_progress')
  const messages = [msg('u1', 'user', [{ type: 'text', text: 'go' }]), first]
  const snapshot = nativeChatDockedTaskListSnapshot(messages)
  expect(snapshot?.id).toBe('m1:call-1')
  expect(nativeChatDockedTaskList(messages)).toEqual(snapshot?.list)

  const replaced = nativeChatDockedTaskListSnapshot([
    ...messages,
    stepCall('m2', 'call-2', 'in_progress')
  ])
  expect(replaced?.id).toBe('m2:call-2')
  expect(replaced?.id).not.toBe(snapshot?.id)
})

it('numbers calls without a provider call id by their position in the message', () => {
  const call = (name: string): NativeChatToolCallBlock => ({
    type: 'tool-call',
    name,
    input: { steps: [{ title: name, status: 'pending' }] },
    state: 'completed'
  })
  const message = msg('m1', 'assistant', [
    call('edit_file'),
    call('update_steps'),
    call('update_steps')
  ])
  const snapshot = nativeChatDockedTaskListSnapshot([message])
  expect(snapshot?.id).toBe('m1:2')
  expect(snapshot?.list.tasks).toEqual([{ content: 'update_steps', status: 'pending' }])
})
