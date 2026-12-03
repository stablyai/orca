import { expect, it } from 'vitest'
import { nativeChatUnansweredPrompt } from './native-chat-live-line'
import { describeNativeChatActiveTurnLabel } from '../turns/native-chat-turn-status'
import type { NativeChatMessage } from '../../native-chat-types'

function row(id: string, role: NativeChatMessage['role'], extra: Partial<NativeChatMessage> = {}) {
  return { id, role, ...extra }
}

it('waits on the newest prompt only while nothing in the live turn answered it', () => {
  const ask = row('ask', 'user')
  expect(nativeChatUnansweredPrompt([ask, row('note', 'system')])?.id).toBe('ask')
  expect(nativeChatUnansweredPrompt([ask, row('reply', 'assistant')])).toBeUndefined()

  // A follow-up behind a turn that already answered: the live turn is still the first one.
  const turn = [ask, row('reply', 'assistant'), row('next', 'user', { queued: true })]
  const live = { key: 'ask', turnKeys: ['ask', 'ask', 'next'] }
  expect(nativeChatUnansweredPrompt(turn, live)).toBeUndefined()
  // An opening send the host still holds is the live turn and is waited on.
  expect(nativeChatUnansweredPrompt(turn, { ...live, key: 'next' })?.id).toBe('next')

  const failed = [ask, row('reply', 'assistant'), row('lost', 'user')]
  expect(nativeChatUnansweredPrompt(failed, undefined, (r) => r.id === 'lost')).toBeUndefined()
  const unsent = [ask, row('reply', 'assistant'), row('lost', 'user', { unsent: true })]
  expect(nativeChatUnansweredPrompt(unsent)).toBeUndefined()
})

it('names the awaited agent only when nothing else describes the turn', () => {
  const base = { thinking: false, waitingFor: 'Claude' }
  expect(describeNativeChatActiveTurnLabel(base)).toEqual({
    source: 'waiting',
    agentName: 'Claude'
  })
  expect(describeNativeChatActiveTurnLabel({ ...base, thinking: true })).toEqual({
    source: 'status',
    key: 'thinking'
  })
  expect(describeNativeChatActiveTurnLabel({ ...base, activityText: 'Reading' }).source).toBe(
    'activity'
  )
  expect(describeNativeChatActiveTurnLabel({ ...base, stopping: true })).toEqual({
    source: 'status',
    key: 'stopping'
  })
})
