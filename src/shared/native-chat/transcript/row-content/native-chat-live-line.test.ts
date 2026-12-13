import { expect, it } from 'vitest'
import { nativeChatLiveTurnAnswered, nativeChatUnansweredPrompt } from './native-chat-live-line'
import {
  describeNativeChatActiveTurnLabel,
  nativeChatBackgroundWaitActivity
} from '../turns/native-chat-turn-status'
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

it('reads the host background-wait activity back as its task count, below Stop and retry', () => {
  for (const count of [1, 2, 12]) {
    expect(
      describeNativeChatActiveTurnLabel({
        thinking: true,
        activityText: nativeChatBackgroundWaitActivity(count)
      })
    ).toEqual({ source: 'backgroundWait', count })
  }
  expect(nativeChatBackgroundWaitActivity(1)).toBe('Waiting for 1 background task\u2026')
  expect(nativeChatBackgroundWaitActivity(3)).toBe('Waiting for 3 background tasks\u2026')
  expect(
    describeNativeChatActiveTurnLabel({
      thinking: false,
      activityText: 'Waiting for some background tasks\u2026'
    }).source
  ).toBe('activity')
  expect(
    describeNativeChatActiveTurnLabel({
      thinking: false,
      stopping: true,
      activityText: nativeChatBackgroundWaitActivity(2)
    })
  ).toEqual({ source: 'status', key: 'stopping' })
})
