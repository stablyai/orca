import { describe, expect, it } from 'vitest'
import { terminalForkPointBefore, terminalForkTurnEnd } from './terminal-fork-point'
import { NATIVE_CHAT_PROVIDER_TURN_START_PRESENTATION } from './transcript/turns/native-chat-provider-turn-start'
import type { NativeChatMessage } from './native-chat-types'

type Row = Pick<NativeChatMessage, 'id' | 'role' | 'source' | 'blocks'>

const row = (id: string, role: Row['role']): Row => ({ id, role, source: 'transcript', blocks: [] })

const rows = [row('u1', 'user'), row('a1', 'assistant'), row('t1', 'tool'), row('u2', 'user')]

describe('terminal fork points', () => {
  it('copies a reply through the tool work that ends its turn', () => {
    expect(terminalForkTurnEnd(rows, 'a1')).toBe('t1')
  })
  it('ends the turn where the provider opens the next one without a prompt', () => {
    const handBack: Row = {
      ...row('n1', 'system'),
      blocks: [
        { type: 'text', text: '', presentation: NATIVE_CHAT_PROVIDER_TURN_START_PRESENTATION }
      ]
    }
    const resumed = [row('u1', 'user'), row('a1', 'assistant'), handBack, row('a2', 'assistant')]
    expect(terminalForkTurnEnd(resumed, 'a1')).toBe('a1')
  })
  it('forks from your message through the turn before it', () => {
    expect(terminalForkPointBefore(rows, 'u2')).toBe('t1')
    expect(terminalForkPointBefore(rows, 'u1')).toBeUndefined()
  })
})
