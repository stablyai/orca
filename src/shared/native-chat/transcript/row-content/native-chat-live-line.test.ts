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

it('reads only the live turn, however long the history', () => {
  function reads(historyTurns: number): number {
    const rows: { id: string; role: NativeChatMessage['role'] }[] = []
    const keys: string[] = []
    for (let turn = 0; turn < historyTurns; turn += 1) {
      rows.push(row(`u${turn}`, 'user'), row(`a${turn}`, 'assistant'))
      keys.push(`u${turn}`, `u${turn}`)
    }
    rows.push(row('live', 'user'), row('note', 'system'), row('held', 'user', { queued: true }))
    keys.push('live', 'live', 'held')
    let count = 0
    const counted = new Proxy(keys, {
      get(target, prop) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          count += 1
          return target[Number(prop)]
        }
        return prop === 'length' ? target.length : undefined
      }
    })
    nativeChatUnansweredPrompt(rows, { key: 'live', turnKeys: counted })
    return count
  }
  expect(reads(10_000)).toBe(reads(10))
})
