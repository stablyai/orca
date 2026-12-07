import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../native-chat-types'
import { nativeChatUserRowForkTarget, type NativeChatForkSupport } from './native-chat-fork-offer'

const m = (id: string, seq: number): NativeChatMessage => ({
  id,
  role: id[0] === 'a' || id[0] === 'f' ? 'assistant' : 'user',
  source: 'transcript',
  timestamp: seq * 1000,
  blocks: [{ type: 'text', text: id }],
  journalPosition: { sequence: seq, index: seq }
})
const CP: NativeChatForkSupport = { kind: 'known', fork: 'checkpoint' }
const TIP: NativeChatForkSupport = { kind: 'known', fork: 'tip', inheritedOriginal: false }
const cp = (throughMessage: NativeChatMessage) => ({ kind: 'checkpoint', throughMessage })
const turnOf = (id: string) => ({ a1: 'u1', c1: 'u1', f1: 'u1', a2: 'u2', st: 'u3' })[id] ?? id

describe('nativeChatUserRowForkTarget', () => {
  it('resolves checkpoints, fresh openers, interleaved turns, floors, and exclusions', () => {
    const [u1, a1, f1, u2] = [m('u1', 10), m('a1', 11), m('f1', 13), m('u2', 15)]
    const [a2, u3, st] = [m('a2', 16), m('u3', 17), m('st', 18)]
    const ua: NativeChatMessage = {
      ...m('ua', 15),
      from: { kind: 'agent', senders: [], orchestration: null }
    }
    const run = (
      messages: NativeChatMessage[],
      message: NativeChatMessage,
      floor = 0,
      hasOlder = false,
      support = CP,
      agentWorking = false,
      live = 'u2'
    ) =>
      nativeChatUserRowForkTarget(
        {
          messages,
          message,
          turnKey: turnOf(message.id),
          turnKeyOf: turnOf,
          liveTurnKey: live,
          latestTurnKey: live,
          agentWorking,
          hasOlder
        },
        {
          support,
          contextFloorSequence: floor,
          forkableItemIds: new Set(live === 'u3' ? ['a1'] : ['a1', 'a2', 'f1'])
        }
      )
    expect(run([u1, a1, u2, a2], u1)).toEqual({ kind: 'fresh' })
    expect(run([u1, a1, u2, a2], u2)).toEqual(cp(a1))
    expect(run([u1, a1, u2, a2], u2, 0, false, CP, true)).toEqual(cp(a1))
    expect(run([u1, a1, u2, f1, a2], u2)).toEqual(cp(f1))
    expect(run([u1, u2, f1, a2], u2)).toEqual(cp(f1))
    const all = [u1, a1, u2, u3, st]
    expect(run(all, u1, 12, true, CP, false, 'u3')).toBeNull()
    expect(run(all, u2, 12, true, CP, false, 'u3')).toEqual({ kind: 'fresh' })
    expect(run(all, u3, 12, true, CP, false, 'u3')).toBeNull()
    expect(run([u1, a1, ua, u3], u3, 12, false, CP, false, 'u3')).toBeNull()
    expect(run(all, st, 12, true, CP, false, 'u3')).toBeNull()
    expect(run(all, u1, 0, true, CP, false, 'u3')).toBeNull()
    expect(run([u1, a1, u2], u2, 0, false, TIP, false, 'u3')).toBeNull()
  })
})
