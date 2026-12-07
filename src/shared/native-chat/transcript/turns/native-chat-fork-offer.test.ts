import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../native-chat-types'
import { nativeChatUserRowForkTarget, type NativeChatForkSupport } from './native-chat-fork-offer'

const msg = (id: string, role: 'user' | 'assistant', seq: number): NativeChatMessage => ({
  id,
  role,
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
    const u1 = msg('u1', 'user', 10)
    const a1 = msg('a1', 'assistant', 11)
    const f1 = msg('f1', 'assistant', 13)
    const u2 = msg('u2', 'user', 15)
    const a2 = msg('a2', 'assistant', 16)
    const u3 = msg('u3', 'user', 17)
    const st = msg('st', 'user', 18)
    const ua: NativeChatMessage = {
      ...msg('ua', 'user', 15),
      from: { kind: 'agent', senders: [], orchestration: null }
    }
    const run = (
      messages: NativeChatMessage[],
      message: NativeChatMessage,
      floor = 0,
      hasOlder = false,
      support = CP,
      working = false,
      live = 'u2',
      forkable = ['a1', 'a2', 'f1']
    ) =>
      nativeChatUserRowForkTarget(
        {
          messages,
          message,
          turnKey: turnOf(message.id),
          turnKeyOf: turnOf,
          liveTurnKey: live,
          latestTurnKey: live,
          agentWorking: working,
          hasOlder
        },
        { support, contextFloorSequence: floor, forkableItemIds: new Set(forkable) }
      )
    expect(run([u1, a1, u2, a2], u1)).toEqual({ kind: 'fresh' })
    expect(run([u1, a1, u2, a2], u2)).toEqual(cp(a1))
    expect(run([u1, a1, u2, a2], u2, 0, false, CP, true)).toEqual(cp(a1))
    expect(run([u1, a1, u2, f1, a2], u2)).toEqual(cp(f1))
    expect(run([u1, u2, f1, a2], u2)).toEqual(cp(f1))
    const all = [u1, a1, u2, u3, st]
    expect(run(all, u1, 12, true, CP, false, 'u3', ['a1'])).toBeNull()
    expect(run(all, u2, 12, true, CP, false, 'u3', ['a1'])).toEqual({ kind: 'fresh' })
    expect(run(all, u3, 12, true, CP, false, 'u3', ['a1'])).toBeNull()
    expect(run([u1, a1, ua, u3], u3, 12, false, CP, false, 'u3', ['a1'])).toBeNull()
    expect(run(all, st, 12, true, CP, false, 'u3', ['a1'])).toBeNull()
    expect(run(all, u1, 0, true, CP, false, 'u3', ['a1'])).toBeNull()
    expect(run([u1, a1, u2], u2, 0, false, TIP, false, 'u3', ['a1'])).toBeNull()
  })
})
