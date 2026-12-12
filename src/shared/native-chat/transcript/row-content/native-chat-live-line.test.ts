import { expect, it } from 'vitest'
import { nativeChatLiveTurnAnswered, nativeChatUnansweredPrompt } from './native-chat-live-line'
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
  const keys = ['ask', 'ask', 'next']
  const answered = nativeChatLiveTurnAnswered(turn, 'ask', keys)
  expect(nativeChatUnansweredPrompt(turn, answered)).toBeUndefined()
  // An opening send the host still holds is the live turn and is waited on.
  const held = nativeChatLiveTurnAnswered(turn, 'next', keys)
  expect(nativeChatUnansweredPrompt(turn, held)?.id).toBe('next')

  const failed = [ask, row('reply', 'assistant'), row('lost', 'user')]
  expect(nativeChatUnansweredPrompt(failed, false, (r) => r.id === 'lost')).toBeUndefined()
  const unsent = [ask, row('reply', 'assistant'), row('lost', 'user', { unsent: true })]
  expect(nativeChatUnansweredPrompt(unsent)).toBeUndefined()

  // A streamed frame (the reply is the newest row) never runs the caller's live-turn scan.
  let scans = 0
  const scan = () => {
    scans += 1
    return false
  }
  expect(nativeChatUnansweredPrompt([ask, row('reply', 'assistant')], scan)).toBeUndefined()
  expect(scans).toBe(0)
  expect(nativeChatUnansweredPrompt([ask], scan)?.id).toBe('ask')
  expect(scans).toBe(1)
})

it("finds the live turn's output wherever draw order splits the turn", () => {
  // Another turn's row drawn between the live turn's output and its later rows.
  const split = [row('u1', 'user'), row('a1', 'assistant'), row('u2', 'user'), row('s1', 'system')]
  expect(nativeChatLiveTurnAnswered(split, 'u1', ['u1', 'u1', 'u2', 'u1'])).toBe(true)
  const late = [row('u0', 'user'), row('u1', 'user'), row('a1', 'assistant'), row('t0', 'tool')]
  expect(nativeChatLiveTurnAnswered(late, 'u1', ['u0', 'u1', 'u1', 'u0'])).toBe(true)
  expect(nativeChatLiveTurnAnswered(late, 'u9', ['u0', 'u1', 'u1', 'u0'])).toBe(false)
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
