import { expect, it } from 'vitest'
import { nativeChatUnsettledTurnKey } from './native-chat-turn-diffs'

// Desktop's transcript slots and the phone's turn diffs both hide changed files by this answer.
it('holds changed files only for the turn the agent is working on', () => {
  expect(nativeChatUnsettledTurnKey('turn', true)).toBe('turn')
  expect(nativeChatUnsettledTurnKey('turn', true, false)).toBe('turn')
  expect(nativeChatUnsettledTurnKey('turn', false)).toBeUndefined()
  // The queue starting its next send: the live key is still the turn that just settled.
  expect(nativeChatUnsettledTurnKey('turn', true, true)).toBeUndefined()
  expect(nativeChatUnsettledTurnKey(undefined, true)).toBeUndefined()
})
