import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../native-chat-types'
import { nativeChatUserRowForkTarget, type NativeChatForkSupport } from './native-chat-fork-offer'

const msg = (id: string, role: 'user' | 'assistant', sequence: number): NativeChatMessage => ({
  id,
  role,
  source: 'transcript',
  timestamp: sequence * 1000,
  blocks: [{ type: 'text', text: id }],
  journalPosition: { sequence, index: sequence }
})

const CHECKPOINT: NativeChatForkSupport = { kind: 'known', fork: 'checkpoint' }
const TIP_ONLY: NativeChatForkSupport = { kind: 'known', fork: 'tip', inheritedOriginal: false }

describe('nativeChatUserRowForkTarget', () => {
  it('resolves preceding checkpoint, fresh first opener, and active-turn fork', () => {
    const u1 = msg('u1', 'user', 1)
    const a1 = msg('a1', 'assistant', 2)
    const u2 = msg('u2', 'user', 3)
    const a2 = msg('a2', 'assistant', 4)
    const keys: Record<string, string> = { u1: 'u1', a1: 'u1', u2: 'u2', a2: 'u2' }
    const run = (message: NativeChatMessage, agentWorking = false) =>
      nativeChatUserRowForkTarget(
        {
          messages: [u1, a1, u2, a2],
          message,
          turnKey: keys[message.id],
          turnKeyOf: (id) => keys[id],
          liveTurnKey: 'u2',
          latestTurnKey: 'u2',
          agentWorking,
          hasOlder: false
        },
        { support: CHECKPOINT, contextFloorSequence: 0, forkableItemIds: new Set(['a1', 'a2']) }
      )
    expect(run(u1)).toEqual({ kind: 'fresh' })
    expect(run(u2)).toEqual({ kind: 'checkpoint', throughMessage: a1 })
    expect(run(u2, true)).toEqual({ kind: 'checkpoint', throughMessage: a1 })
  })

  it('respects /clear floor, older pages, unanswered turns, steers, and tip-only agents', () => {
    const u1 = msg('u1', 'user', 10)
    const a1 = msg('a1', 'assistant', 11)
    const u2 = msg('u2', 'user', 15)
    const uAgent: NativeChatMessage = {
      ...msg('uAgent', 'user', 15),
      from: { kind: 'agent', senders: [], orchestration: null }
    }
    const u3 = msg('u3', 'user', 16)
    const steer = msg('steer', 'user', 17)
    const keys: Record<string, string> = {
      u1: 'u1',
      a1: 'u1',
      u2: 'u2',
      uAgent: 'uAgent',
      u3: 'u3',
      steer: 'u3'
    }
    const run = (
      message: NativeChatMessage,
      floor = 12,
      hasOlder = true,
      support = CHECKPOINT,
      messages = [u1, a1, u2, u3, steer]
    ) =>
      nativeChatUserRowForkTarget(
        {
          messages,
          message,
          turnKey: keys[message.id],
          turnKeyOf: (id) => keys[id],
          liveTurnKey: 'u3',
          latestTurnKey: 'u3',
          agentWorking: false,
          hasOlder
        },
        { support, contextFloorSequence: floor, forkableItemIds: new Set(['a1']) }
      )
    expect(run(u1)).toBeNull()
    expect(run(u2)).toEqual({ kind: 'fresh' })
    expect(run(u3)).toBeNull()
    expect(run(u3, 12, false, CHECKPOINT, [u1, a1, uAgent, u3])).toBeNull()
    expect(run(steer)).toBeNull()
    expect(run(u1, 0)).toBeNull()
    expect(run(u2, 0, false, TIP_ONLY, [u1, a1, u2])).toBeNull()
  })
})
